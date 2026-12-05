import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { diffLines } from "diff";
import type { ProjectSettings } from "./project-settings.ts";
import {
  detectAvailableEngines,
  findBinaryPath,
  resolveCompileEngine,
  syncProjectDirIncremental,
} from "./latex-engine.ts";

const execFileAsync = promisify(execFile);

const DIFF_PREAMBLE_BLOCK = `% Open-Overleaf Redline Diff Macros
\\makeatletter
\\@ifpackageloaded{xcolor}{}{\\usepackage{xcolor}}
\\@ifpackageloaded{ulem}{}{\\usepackage[normalem]{ulem}}
\\makeatother
\\providecommand{\\DIFadd}[1]{{\\protect\\color{blue}#1}}
\\providecommand{\\DIFdel}[1]{{\\protect\\color{red}\\sout{#1}}}
\\providecommand{\\DIFaddbegin}{}
\\providecommand{\\DIFaddend}{}
\\providecommand{\\DIFdelbegin}{}
\\providecommand{\\DIFdelend}{}
`;

function stripTrailingComment(line: string): string {
  return line.replace(/(^|[^\\])%.*$/, "$1").trimEnd();
}

function isSimpleProseLine(line: string): boolean {
  const t = line.trim();
  if (!t || t.startsWith("%")) return false;
  if (/^\\(begin|end|documentclass|usepackage|section|subsection|subsubsection|chapter|part|title|author|date|bibliography|bibliographystyle|input|include|label|caption|item\b|midrule|toprule|bottomrule|hline|centering)/.test(t)) {
    return false;
  }
  return !t.includes("\\begin{") && !t.includes("\\end{") && !t.includes("&") && !t.includes("$");
}

/**
 * Pure-JS fallback redline generator when the `latexdiff` binary is unavailable.
 * Wraps modified prose/lines with standard `\\DIFadd` / `\\DIFdel` commands safely.
 */
export function buildFallbackLatexDiff(oldTex: string, newTex: string): string {
  const chunks = diffLines(oldTex, newTex);
  const out: string[] = [];

  for (const part of chunks) {
    if (!part.added && !part.removed) {
      out.push(part.value);
      continue;
    }
    const lines = part.value.split("\n");
    const trailingNewline = part.value.endsWith("\n");
    const limit = trailingNewline ? lines.length - 1 : lines.length;
    const processed: string[] = [];

    for (let i = 0; i < limit; i++) {
      const cleanLine = stripTrailingComment(lines[i]);
      if (!cleanLine.trim()) {
        if (!part.removed) processed.push(lines[i]);
        continue;
      }
      if (!isSimpleProseLine(cleanLine)) {
        if (part.added) processed.push(lines[i]);
        continue;
      }
      if (part.removed) {
        processed.push(`\\DIFdelbegin \\DIFdel{${cleanLine.trim()}}\\DIFdelend`);
      } else {
        processed.push(`\\DIFaddbegin \\DIFadd{${cleanLine.trim()}}\\DIFaddend`);
      }
    }

    if (processed.length > 0) {
      out.push(processed.join("\n") + (trailingNewline ? "\n" : ""));
    }
  }

  return out.join("");
}

/**
 * Ensures redline macros are loaded in the document preamble before `\begin{document}`.
 */
export function injectDiffPreamble(texSource: string): string {
  if (texSource.includes("\\DIFadd") && texSource.includes("\\providecommand{\\DIFadd}")) {
    return texSource;
  }
  const beginDocMatch = texSource.match(/\\begin\{document\}/);
  if (!beginDocMatch || beginDocMatch.index === undefined) {
    return texSource;
  }
  const idx = beginDocMatch.index;
  return `${texSource.slice(0, idx)}${DIFF_PREAMBLE_BLOCK}${texSource.slice(idx)}`;
}

/**
 * Generates redline LaTeX source via system `latexdiff` when installed, falling back to `buildFallbackLatexDiff`.
 */
export async function generateRedlineTex(params: {
  workDir: string;
  oldTex: string;
  newTex: string;
}): Promise<{ diffTex: string; method: "latexdiff" | "js-fallback" }> {
  const { workDir, oldTex, newTex } = params;
  const latexdiffBin = await findBinaryPath("latexdiff");
  if (latexdiffBin) {
    const oldTmp = path.join(workDir, "__oo_diff_old.tex");
    const newTmp = path.join(workDir, "__oo_diff_new.tex");
    fs.writeFileSync(oldTmp, oldTex, "utf-8");
    fs.writeFileSync(newTmp, newTex, "utf-8");

    try {
      const { stdout } = await execFileAsync(latexdiffBin, [oldTmp, newTmp], {
        cwd: workDir,
        maxBuffer: 20 * 1024 * 1024,
        timeout: 25000,
      });
      if (stdout.trim()) {
        return { diffTex: stdout, method: "latexdiff" };
      }
    } catch {
      // Fall back to built-in JS diff when latexdiff errors on complex macros
    }
  }

  return {
    diffTex: buildFallbackLatexDiff(oldTex, newTex),
    method: "js-fallback",
  };
}

/**
 * Compiles a redline PDF comparing two Git revisions of either a standalone TeX root file or an \input subfile.
 */
export async function compileDiffPdf(params: {
  repoRoot: string;
  projectDir: string;
  projectName: string;
  oldSha: string;
  newSha?: string;
  filePath: string;
  mainFile?: string;
  requestedEngine?: string;
  projectSettings?: ProjectSettings | null;
}): Promise<{
  diffPdfPath: string;
  sizeBytes: number;
  engine: string;
  diffMethod: "latexdiff" | "js-fallback";
  compiledEntry: string;
}> {
  const {
    repoRoot,
    projectDir,
    projectName,
    oldSha,
    newSha = "WORKING",
    filePath,
    mainFile = "main.tex",
    requestedEngine,
    projectSettings = null,
  } = params;

  const normalizedFile = filePath.replace(/^\/+/, "");
  const normalizedMain = mainFile.replace(/^\/+/, "");
  const relGitPath = path.posix.join(projectName, normalizedFile.replace(/\\/g, "/"));

  // Treat a file that did not exist at oldSha as empty so initial additions still diff cleanly
  const oldContent = await execFileAsync("git", ["show", `${oldSha}:${relGitPath}`], {
    cwd: repoRoot,
    maxBuffer: 10 * 1024 * 1024,
  })
    .then((r) => r.stdout)
    .catch(() => "");

  let newContent: string;
  if (newSha === "WORKING") {
    const currentAbs = path.resolve(projectDir, normalizedFile);
    if (!fs.existsSync(currentAbs)) {
      throw new Error(`File "${normalizedFile}" not found in workspace`);
    }
    newContent = fs.readFileSync(currentAbs, "utf-8");
  } else {
    const { stdout } = await execFileAsync("git", ["show", `${newSha}:${relGitPath}`], {
      cwd: repoRoot,
      maxBuffer: 10 * 1024 * 1024,
    });
    newContent = stdout;
  }

  const workDir = `/tmp/oo-preview/${projectName}-diff`;
  fs.mkdirSync(workDir, { recursive: true });
  syncProjectDirIncremental(projectDir, workDir);

  const { diffTex, method: diffMethod } = await generateRedlineTex({
    workDir,
    oldTex: oldContent,
    newTex: newContent,
  });

  const isStandaloneDoc = /\\documentclass(?:\[[^\]]*\])?\{/.test(newContent);
  let targetEntryRel: string;
  let compileCwd: string;
  let compileBase: string;
  let generatedPdfPath: string;

  if (isStandaloneDoc) {
    const diffDir = path.dirname(path.resolve(workDir, normalizedFile));
    fs.mkdirSync(diffDir, { recursive: true });
    compileCwd = diffDir;
    compileBase = "__oo_diff.tex";
    targetEntryRel = normalizedFile;
    fs.writeFileSync(path.join(diffDir, compileBase), injectDiffPreamble(diffTex), "utf-8");
    generatedPdfPath = path.join(diffDir, "__oo_diff.pdf");
  } else {
    // Subfile (e.g. sections/02_introduction.tex): write redlined subfile in place & compile parent root document
    const subAbs = path.resolve(workDir, normalizedFile);
    fs.mkdirSync(path.dirname(subAbs), { recursive: true });
    fs.writeFileSync(subAbs, diffTex, "utf-8");

    const mainAbs = path.resolve(workDir, normalizedMain);
    if (!fs.existsSync(mainAbs)) {
      throw new Error(`Parent document "${normalizedMain}" not found for subfile diff "${normalizedFile}"`);
    }
    fs.writeFileSync(mainAbs, injectDiffPreamble(fs.readFileSync(mainAbs, "utf-8")), "utf-8");

    compileCwd = path.dirname(mainAbs);
    compileBase = path.basename(mainAbs);
    targetEntryRel = normalizedMain;
    generatedPdfPath = path.join(compileCwd, compileBase.replace(/\.tex$/i, ".pdf"));
  }

  const availableEngines = await detectAvailableEngines();
  if (availableEngines.length === 0) {
    throw new Error("No LaTeX compiler installed on server");
  }

  const engine = resolveCompileEngine({
    requestedEngine: requestedEngine || projectSettings?.engine || "auto",
    projectSettings,
    projectDir: workDir,
    mainFile: targetEntryRel,
    availableEngines,
  });
  const latexmkBin = await findBinaryPath("latexmk");

  try {
    if (fs.existsSync(generatedPdfPath)) fs.unlinkSync(generatedPdfPath);
  } catch {}

  if (latexmkBin) {
    const flag = engine === "xelatex" ? "-xelatex" : engine === "lualatex" ? "-lualatex" : "-pdf";
    await execFileAsync(latexmkBin, [flag, "-interaction=nonstopmode", "-f", compileBase], {
      cwd: compileCwd,
      timeout: 60000,
    }).catch(() => {});
  } else {
    const bin = (await findBinaryPath(engine)) || `/usr/bin/${engine}`;
    await execFileAsync(bin, ["-interaction=nonstopmode", compileBase], { cwd: compileCwd, timeout: 45000 }).catch(() => {});
    await execFileAsync(bin, ["-interaction=nonstopmode", compileBase], { cwd: compileCwd, timeout: 45000 }).catch(() => {});
  }

  if (!fs.existsSync(generatedPdfPath)) {
    const logPath = path.join(compileCwd, compileBase.replace(/\.tex$/i, ".log"));
    const tail = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf-8").slice(-1500) : "";
    throw new Error(`Redline PDF compilation produced no output${tail ? `\n${tail}` : ""}`);
  }

  const rootDiffPdf = path.join(workDir, "diff.pdf");
  fs.copyFileSync(generatedPdfPath, rootDiffPdf);

  return {
    diffPdfPath: rootDiffPdf,
    sizeBytes: fs.statSync(rootDiffPdf).size,
    engine,
    diffMethod,
    compiledEntry: targetEntryRel,
  };
}
