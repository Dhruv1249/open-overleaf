import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import type { ProjectSettings } from "./project-settings.ts";

const execFileAsync = promisify(execFile);

export type ResolvedTexEngine = "pdflatex" | "xelatex" | "lualatex";

const BUILD_ARTIFACT_EXTENSIONS = new Set([
  ".aux", ".toc", ".lof", ".lot", ".out", ".log", ".fls", ".fdb_latexmk",
  ".bcf", ".run.xml", ".bbl", ".blg", ".synctex.gz", ".xdv",
  ".nav", ".snm", ".vrb", ".idx", ".ind", ".ilg", ".glo", ".gls", ".glg",
]);

/**
 * Checks whether a binary exists on PATH or standard system locations.
 */
export async function findBinaryPath(binaryName: string): Promise<string | null> {
  const pathEnv = process.env.PATH || "/usr/local/bin:/usr/bin:/bin";
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, binaryName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {}
  }
  for (const fallback of ["/usr/bin", "/usr/local/bin", "/Library/TeX/texbin"]) {
    const candidate = path.join(fallback, binaryName);
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    const { stdout } = await execFileAsync("which", [binaryName]);
    const found = stdout.trim().split("\n")[0];
    return found || null;
  } catch {
    return null;
  }
}

/**
 * Returns installed TeX engines on the host system.
 */
export async function detectAvailableEngines(): Promise<ResolvedTexEngine[]> {
  const candidates: ResolvedTexEngine[] = ["pdflatex", "xelatex", "lualatex"];
  const found: ResolvedTexEngine[] = [];
  for (const engine of candidates) {
    if (await findBinaryPath(engine)) {
      found.push(engine);
    }
  }
  return found;
}

/**
 * Scans a TeX file (and top-level local \input/\include files) to detect XeLaTeX/LuaLaTeX requirements
 * or explicit % !TeX program magic comments.
 */
export function detectEngineFromSource(projectDir: string, mainFile: string): ResolvedTexEngine | null {
  const mainPath = path.join(projectDir, mainFile);
  if (!fs.existsSync(mainPath)) return null;

  let mainContent = "";
  try {
    mainContent = fs.readFileSync(mainPath, "utf-8");
  } catch {
    return null;
  }

  // 1. Check % !TeX program = ... magic comments in first 30 lines
  const headerLines = mainContent.split("\n").slice(0, 30);
  for (const line of headerLines) {
    const magic = line.match(/^%\s*!tex\s+(?:ts-)?program\s*=\s*(pdflatex|xelatex|lualatex)\b/i);
    if (magic) {
      return magic[1].toLowerCase() as ResolvedTexEngine;
    }
  }

  // Gather preamble + up to 5 locally included files to inspect packages
  let combinedPreamble = mainContent.slice(0, 16000);
  const inputMatches = mainContent.matchAll(/\\(?:input|include|usepackage)\s*\{([^}]+)\}/g);
  let inspected = 0;
  for (const m of inputMatches) {
    if (inspected >= 5) break;
    const ref = m[1].trim();
    const candidates = [ref, `${ref}.tex`, `${ref}.sty`];
    for (const cand of candidates) {
      const candPath = path.resolve(path.dirname(mainPath), cand);
      if (candPath.startsWith(path.resolve(projectDir)) && fs.existsSync(candPath) && fs.statSync(candPath).isFile()) {
        try {
          combinedPreamble += "\n" + fs.readFileSync(candPath, "utf-8").slice(0, 8000);
          inspected++;
        } catch {}
        break;
      }
    }
  }

  // Strip comments before checking package heuristics
  const uncommented = combinedPreamble
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("%"))
    .join("\n");

  if (
    /\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(fontspec|xeCJK|polyglossia|unicode-math|xltxtra|xunicode)\b/.test(uncommented) ||
    /\\set(?:main|sans|mono)font\b/.test(uncommented)
  ) {
    return "xelatex";
  }

  if (
    /\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(luacode|luatexbase|luamplib|luaotfload)\b/.test(uncommented) ||
    /\\directlua\b/.test(uncommented)
  ) {
    return "lualatex";
  }

  return "pdflatex";
}

/**
 * Resolves the concrete TeX engine to run given request override, magic comments,
 * project settings (.overleaf.json), and source heuristics. Defaults to pdflatex.
 */
export function resolveCompileEngine(params: {
  requestedEngine?: string | null;
  projectSettings?: ProjectSettings | null;
  projectDir: string;
  mainFile: string;
  availableEngines: ResolvedTexEngine[];
}): ResolvedTexEngine {
  const { requestedEngine, projectSettings, projectDir, mainFile, availableEngines } = params;

  const pickAvailable = (preferred: ResolvedTexEngine): ResolvedTexEngine => {
    if (availableEngines.includes(preferred)) return preferred;
    if (availableEngines.includes("pdflatex")) return "pdflatex";
    return availableEngines[0] || preferred;
  };

  if (requestedEngine && requestedEngine !== "auto" && requestedEngine !== "latexmk") {
    if (requestedEngine === "pdflatex" || requestedEngine === "xelatex" || requestedEngine === "lualatex") {
      return pickAvailable(requestedEngine);
    }
  }

  // Magic comment in source takes precedence over default settings when engine is auto/latexmk
  const magicOrHeuristic = detectEngineFromSource(projectDir, mainFile);

  const mainPath = path.join(projectDir, mainFile);
  if (fs.existsSync(mainPath)) {
    try {
      const head = fs.readFileSync(mainPath, "utf-8").split("\n").slice(0, 30).join("\n");
      const magic = head.match(/^%\s*!tex\s+(?:ts-)?program\s*=\s*(pdflatex|xelatex|lualatex)\b/im);
      if (magic) {
        return pickAvailable(magic[1].toLowerCase() as ResolvedTexEngine);
      }
    } catch {}
  }

  const settingsEngine = projectSettings?.engine || projectSettings?.compiler;
  if (
    settingsEngine &&
    settingsEngine !== "auto" &&
    settingsEngine !== "latexmk" &&
    (settingsEngine === "pdflatex" || settingsEngine === "xelatex" || settingsEngine === "lualatex")
  ) {
    return pickAvailable(settingsEngine);
  }

  return pickAvailable(magicOrHeuristic || "pdflatex");
}

/**
 * Auto-detects the most likely root .tex file inside a project directory.
 */
export function detectMainTexFile(projectDir: string): string {
  if (!fs.existsSync(projectDir)) return "main.tex";

  const texFiles: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), entryRel);
      } else if (entry.name.toLowerCase().endsWith(".tex")) {
        texFiles.push(entryRel);
      }
    }
  };
  walk(projectDir, "");

  if (texFiles.includes("main.tex")) {
    const content = fs.readFileSync(path.join(projectDir, "main.tex"), "utf-8");
    if (content.includes("\\documentclass")) return "main.tex";
  }

  // Prefer root-level .tex with \documentclass and \begin{document}
  const sorted = [...texFiles].sort((a, b) => a.split("/").length - b.split("/").length);
  for (const relPath of sorted) {
    try {
      const content = fs.readFileSync(path.join(projectDir, relPath), "utf-8");
      if (content.includes("\\documentclass") && content.includes("\\begin{document}")) {
        return relPath;
      }
    } catch {}
  }

  return sorted[0] || "main.tex";
}

/**
 * Incrementally mirrors sourceDir into destDir, copying only new/modified files
 * and preserving timestamps and LaTeX build cache files for fast latexmk runs.
 */
export function syncProjectDirIncremental(sourceDir: string, destDir: string): void {
  if (!fs.existsSync(sourceDir)) return;
  fs.mkdirSync(destDir, { recursive: true });

  const sourceFiles = new Set<string>();

  const copyChanged = (srcSub: string, dstSub: string, relBase: string) => {
    fs.mkdirSync(dstSub, { recursive: true });
    for (const entry of fs.readdirSync(srcSub, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".next") continue;
      const srcPath = path.join(srcSub, entry.name);
      const dstPath = path.join(dstSub, entry.name);
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        copyChanged(srcPath, dstPath, relPath);
      } else {
        sourceFiles.add(relPath);
        const srcStat = fs.statSync(srcPath);
        let shouldCopy = true;
        if (fs.existsSync(dstPath)) {
          try {
            const dstStat = fs.statSync(dstPath);
            if (dstStat.size === srcStat.size && Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 5) {
              shouldCopy = false;
            }
          } catch {}
        }
        if (shouldCopy) {
          fs.copyFileSync(srcPath, dstPath);
          try {
            fs.utimesSync(dstPath, srcStat.atime, srcStat.mtime);
          } catch {}
        }
      }
    }
  };

  copyChanged(sourceDir, destDir, "");

  // Remove deleted source files from destDir while keeping build artifacts intact
  const pruneDeleted = (curDst: string, relBase: string) => {
    if (!fs.existsSync(curDst)) return;
    for (const entry of fs.readdirSync(curDst, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const fullPath = path.join(curDst, entry.name);
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        pruneDeleted(fullPath, relPath);
      } else {
        const lower = entry.name.toLowerCase();
        const isArtifact =
          lower.endsWith(".synctex.gz") ||
          lower.endsWith(".pdf") ||
          BUILD_ARTIFACT_EXTENSIONS.has(path.extname(lower));
        if (!isArtifact && !sourceFiles.has(relPath)) {
          try { fs.unlinkSync(fullPath); } catch {}
        }
      }
    }
  };

  pruneDeleted(destDir, "");
}

/**
 * Deletes cached TeX build artifacts in a directory (recursively).
 */
export function cleanBuildArtifactsInDir(dir: string, options?: { removePdf?: boolean }): string[] {
  const removed: string[] = [];
  if (!fs.existsSync(dir)) return removed;
  const removePdf = Boolean(options?.removePdf);

  const walk = (curDir: string) => {
    for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(curDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else {
        const lower = entry.name.toLowerCase();
        const ext = path.extname(lower);
        const matchesArtifact =
          lower.endsWith(".synctex.gz") ||
          BUILD_ARTIFACT_EXTENSIONS.has(ext) ||
          (removePdf && ext === ".pdf");
        if (matchesArtifact) {
          try {
            fs.unlinkSync(fullPath);
            removed.push(entry.name);
          } catch {}
        }
      }
    }
  };

  walk(dir);
  return removed;
}
