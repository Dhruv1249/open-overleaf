import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { execFileAsync, getProjectsDir, resolveSafePath } from "../git.ts";
import { cleanBuildArtifactsInDir, findBinaryPath } from "../../latex-engine.ts";
import { filterCompilationLog, parseLatexDiagnostics } from "../../latex-diagnostics.ts";
import { readProjectSettings } from "../../project-settings.ts";
import { countLatexWordsFallback, parseTexcountOutput } from "../../texcount.ts";
import type { ToolDefinition } from "../types.ts";

function getInternalAppUrl(): string {
  return process.env.INTERNAL_APP_URL || `http://127.0.0.1:${process.env.PORT || "8080"}`;
}

function getEffectiveMCPToken(): string {
  if (process.env.OVERLEAF_MCP_TOKEN) {
    return process.env.OVERLEAF_MCP_TOKEN;
  }
  const secretString = process.env.OVERLEAF_MCP_SECRET || process.env.SESSION_SECRET || "open_overleaf_mcp_secret";
  let ghTokenHash = process.env.GITHUB_TOKEN_HASH || "";
  if (!ghTokenHash) {
    const rawSecret = process.env.GITHUB_CLIENT_SECRET || "default_gh_token";
    ghTokenHash = crypto.createHash("sha256").update(rawSecret).digest("hex");
  }
  const repoName = process.env.GITHUB_SINGLE_REPO_NAME || "overleaf-projects";
  const rawCombined = `${secretString}:${ghTokenHash}:${repoName}`;
  return crypto.createHash("sha256").update(rawCombined).digest("hex");
}

export function buildInternalHeaders(): Record<string, string> {
  let activeToken = "";
  try {
    activeToken = getEffectiveMCPToken();
  } catch {
    activeToken = process.env.SESSION_SECRET || "";
  }
  return {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${activeToken}`,
    "x-internal-mcp": "true",
    "x-internal-token": activeToken,
  };
}

export async function getPDFPageCount(pdfFilePath: string): Promise<number> {
  if (!fs.existsSync(pdfFilePath)) {
    return 0;
  }
  try {
    const pdfinfoBin = (await findBinaryPath("pdfinfo")) || "pdfinfo";
    const { stdout } = await execFileAsync(pdfinfoBin, [pdfFilePath]);
    const pageMatch = stdout.match(/Pages:\s+(\d+)/);
    if (pageMatch) {
      return parseInt(pageMatch[1], 10);
    }
  } catch {
    return 0;
  }
  return 0;
}

export { parseLatexDiagnostics };

export const compileToolDefinitions: ToolDefinition[] = [
  {
    name: "compile_project",
    description: "Compiles a LaTeX project via latexmk (single multi-pass run) with smart engine auto-detection, clean rebuild support, and full structured diagnostics.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        mainFile: { type: "string", description: "Entry .tex file to compile (default: project setting or main.tex)" },
        entryFile: { type: "string", description: "Alias for mainFile" },
        engine: { type: "string", enum: ["auto", "pdflatex", "xelatex", "lualatex", "latexmk"], description: "Compilation engine (default: auto)" },
        cleanFirst: { type: "boolean", description: "Delete cached build artifacts (.aux, .bbl, .fdb_latexmk, etc.) and compile cleanly from scratch (default: false)" },
        shellEscape: { type: "boolean", description: "Enable -shell-escape for minted/svg (default: project setting or false)" },
        haltOnError: { type: "boolean", description: "Stop immediately on first LaTeX error (default: false)" },
        draftMode: { type: "boolean", description: "Run fast -draftmode pass without embedding images (default: false)" },
        maxRuns: { type: "number", description: "Maximum passes when backend falls back to direct engine without latexmk (default: 2, max: 4)" },
        forceMultiPass: { type: "boolean", description: "Force additional backend pass check even when latexmk ran (default: false)" },
        includeFullLog: { type: "boolean", description: "Whether to return the complete raw stdout log (default: false; use get_compilation_log instead)" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "clean_build_artifacts",
    description: "Cleans cached auxiliary build files (.aux, .toc, .out, .log, .fls, .fdb_latexmk, .bcf, .run.xml, .bbl) to resolve corrupted cross-reference caches and stale compilation crashes.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        removePdf: { type: "boolean", description: "Also delete the generated .pdf file (default: false)" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "preview_tikz",
    description: "Compiles an isolated TikZ snippet or standalone diagram in under 1 second and returns a native image preview.",
    inputSchema: {
      type: "object",
      properties: {
        snippet: { type: "string", description: "TikZ code snippet (e.g. \\begin{tikzpicture} ... \\end{tikzpicture} or \\tikz{...})" },
        libraries: { type: "string", description: "Comma-separated list of additional TikZ libraries (e.g. 'arrows.meta,positioning,calc')" },
        engine: { type: "string", enum: ["pdflatex", "xelatex"], description: "Compiler engine (default: pdflatex)" },
        dpi: { type: "number", description: "Resolution DPI of rendered PNG (default: 150)" },
        returnImageContent: { type: "boolean", description: "Include native MCP ImageContent in response (default: true)" },
      },
      required: ["snippet"],
    },
  },
  {
    name: "get_compilation_log",
    description: "Retrieves and filters the compilation log from the last compile run (supports errorsOnly, warningsOnly, grep, line range, or tail lines).",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        logFile: { type: "string", description: "Optional specific log filename in build dir (default: compile.log / main.log)" },
        lines: { type: "number", description: "Number of lines from end of filtered log" },
        startLine: { type: "number", description: "1-indexed start line" },
        endLine: { type: "number", description: "1-indexed end line" },
        errorsOnly: { type: "boolean", description: "Return only error lines with line numbers" },
        warningsOnly: { type: "boolean", description: "Return only warnings, overfull/underfull boxes, and undefined refs/citations" },
        grep: { type: "string", description: "Substring or regex filter (case-insensitive)" },
        maxOutputLines: { type: "number", description: "Safety cap on returned lines (default: 500)" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "get_word_count",
    description: "Computes word count statistics for a LaTeX project's main .tex file using texcount (with LaTeX-aware fallback).",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        mainFile: { type: "string", description: "Target .tex file (default: project setting or main.tex)" },
      },
      required: ["projectName"],
    },
  },
];

export async function handleCompileTool(name: string, args: Record<string, any>): Promise<any> {
  if (name === "compile_project") {
    const projectName = String(args?.projectName);
    const entryFilename = args?.mainFile || args?.entryFile ? String(args?.mainFile || args?.entryFile) : undefined;
    const engineName = String(args?.engine || "auto");
    const cleanFirst = Boolean(args?.cleanFirst);
    const forceMultiPass = Boolean(args?.forceMultiPass);
    const maxRuns = Math.min(Math.max(parseInt(String(args?.maxRuns || "2"), 10), 1), 4);
    const includeFullLog = Boolean(args?.includeFullLog);

    let result: any = null;
    let runsCompleted = 0;
    let lastLog = "";

    for (let run = 1; run <= maxRuns; run++) {
      runsCompleted = run;
      const payload: Record<string, any> = {
        engine: engineName,
        cleanFirst: run === 1 ? cleanFirst : false,
      };
      if (entryFilename) payload.mainFile = entryFilename;
      if (args?.shellEscape !== undefined) payload.shellEscape = Boolean(args.shellEscape);
      if (args?.haltOnError !== undefined) payload.haltOnError = Boolean(args.haltOnError);
      if (args?.draftMode !== undefined) payload.draftMode = Boolean(args.draftMode);

      const response = await fetch(`${getInternalAppUrl()}/api/projects/${encodeURIComponent(projectName)}/compile`, {
        method: "POST",
        headers: buildInternalHeaders(),
        body: JSON.stringify(payload),
      });
      result = await response.json().catch(() => ({}));
      if (!response.ok && response.status !== 422) {
        throw new Error(`Compile request failed (HTTP ${response.status}): ${result?.error || JSON.stringify(result)}`);
      }

      lastLog = result?.log ?? "";

      // latexmk already performs multi-pass convergence internally; do not run an extra outer loop unless requested
      if (result?.method === "latexmk" && !forceMultiPass) {
        break;
      }

      const needsRerun =
        lastLog.includes("Rerun to get cross-references right") ||
        lastLog.includes("Label(s) may have changed") ||
        lastLog.includes("Please rerun LaTeX");

      if (!needsRerun || run >= maxRuns || !result?.ok) {
        break;
      }
    }

    const compiledPdfName = result?.pdfFile || (entryFilename || "main.tex").replace(/\.tex$/i, ".pdf");
    let localPdfPath = path.join("/tmp/oo-compile", projectName, compiledPdfName);
    if (!fs.existsSync(localPdfPath) && entryFilename) {
      const fallbackPath = path.join("/tmp/oo-compile", projectName, path.basename(entryFilename).replace(/\.tex$/i, ".pdf"));
      if (fs.existsSync(fallbackPath)) {
        localPdfPath = fallbackPath;
      }
    }
    const calculatedPageCount = fs.existsSync(localPdfPath) ? await getPDFPageCount(localPdfPath) : 0;
    const parsed = parseLatexDiagnostics(lastLog, 100);

    const logLines = lastLog.split("\n");
    const rawLogSnippet = logLines.slice(Math.max(0, logLines.length - 45)).join("\n");

    const isSuccess = Boolean(result?.ok);
    const resolvedEngine = result?.engine || engineName;
    const summary = isSuccess
      ? `Compilation succeeded (${resolvedEngine} via ${result?.method || "latexmk"}) in ${runsCompleted} invocation(s) (${calculatedPageCount} page(s), ${parsed.totalWarnings} warning(s))`
      : `Compilation failed (${resolvedEngine}) with ${parsed.totalErrors || 1} error(s)`;

    return {
      status: isSuccess ? "compiled" : "failed",
      engine: resolvedEngine,
      method: result?.method || "latexmk",
      durationMs: result?.durationMs,
      pdfFile: result?.pdfFile ?? compiledPdfName,
      pdfPath: result?.pdfFile ?? compiledPdfName,
      pageCount: calculatedPageCount,
      errorCount: parsed.totalErrors || (isSuccess ? 0 : 1),
      warningCount: parsed.totalWarnings,
      truncatedDiagnostics: parsed.truncated,
      errors: parsed.errors.length > 0 ? parsed.errors : (isSuccess ? [] : [{ message: result?.error || "Compilation failed" }]),
      warnings: parsed.warnings,
      summary,
      runsCompleted,
      rawLogSnippet,
      ...(includeFullLog ? { outputLog: lastLog, log: lastLog } : {}),
    };
  }

  if (name === "clean_build_artifacts") {
    const projectName = String(args?.projectName);
    const removePdf = Boolean(args?.removePdf);

    const dirsToCheck = [
      path.join("/tmp/oo-compile", projectName),
      resolveSafePath(projectName, "."),
    ];

    const removedFiles: string[] = [];
    for (const dir of dirsToCheck) {
      removedFiles.push(...cleanBuildArtifactsInDir(dir, { removePdf }));
    }

    return {
      success: true,
      message: `Cleaned ${removedFiles.length} build artifact(s) for project ${projectName}`,
      removedCount: removedFiles.length,
      cleanedCount: removedFiles.length,
      cleanedFiles: removedFiles,
    };
  }

  if (name === "preview_tikz") {
    const snippet = String(args?.snippet || "").trim();
    if (!snippet) throw new Error("snippet cannot be empty");

    const extraLibs = String(args?.libraries || "arrows.meta,calc,positioning,shapes").trim();
    const engine = String(args?.engine || "pdflatex");
    const dpi = Math.min(Math.max(parseInt(String(args?.dpi || "150"), 10), 72), 300);
    const returnImageContent = args?.returnImageContent !== false;

    const tmpDir = "/tmp/oo-tikz";
    fs.mkdirSync(tmpDir, { recursive: true });

    const hash = crypto.createHash("md5").update(snippet).digest("hex").slice(0, 10);
    const texPath = path.join(tmpDir, `tikz_${hash}.tex`);
    const pdfPath = path.join(tmpDir, `tikz_${hash}.pdf`);
    const pngPrefix = path.join(tmpDir, `tikz_${hash}`);

    const standaloneDoc = `\\documentclass[tikz,border=4pt]{standalone}
\\usepackage{amsmath,amssymb}
\\usepackage{tikz}
\\usetikzlibrary{${extraLibs}}
\\begin{document}
${snippet}
\\end{document}
`;

    fs.writeFileSync(texPath, standaloneDoc, "utf-8");

    try {
      const compilerBin = (await findBinaryPath(engine === "xelatex" ? "xelatex" : "pdflatex")) || (engine === "xelatex" ? "xelatex" : "pdflatex");
      await execFileAsync(compilerBin, [
        "-interaction=nonstopmode",
        `-output-directory=${tmpDir}`,
        texPath,
      ]);
    } catch (compileErr: any) {
      const logPath = path.join(tmpDir, `tikz_${hash}.log`);
      const logContent = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf-8") : compileErr.message;
      const { errors } = parseLatexDiagnostics(logContent);
      throw new Error(`TikZ compilation failed: ${errors[0]?.message || compileErr.message}`);
    }

    if (!fs.existsSync(pdfPath)) {
      throw new Error("TikZ PDF was not produced");
    }

    const pdftoppmBin = (await findBinaryPath("pdftoppm")) || "pdftoppm";
    await execFileAsync(pdftoppmBin, [
      "-png", "-r", String(dpi),
      "-f", "1", "-l", "1",
      pdfPath, pngPrefix,
    ]);

    const generatedPng = `${pngPrefix}-1.png`;
    const fallbackPng = `${pngPrefix}-01.png`;
    const finalPng = fs.existsSync(generatedPng) ? generatedPng : fallbackPng;

    if (!fs.existsSync(finalPng)) {
      throw new Error("Failed to rasterize TikZ preview to PNG");
    }

    const pngBase64 = returnImageContent ? fs.readFileSync(finalPng).toString("base64") : undefined;

    return {
      success: true,
      previewPath: finalPng,
      engine,
      dpi,
      message: "TikZ preview generated successfully",
      ...(pngBase64
        ? {
            _mcpContent: [
              {
                type: "text",
                text: JSON.stringify({ success: true, previewPath: finalPng, engine, dpi }),
              },
              {
                type: "image",
                data: pngBase64,
                mimeType: "image/png",
              },
            ],
          }
        : {}),
    };
  }

  if (name === "get_compilation_log") {
    const projectName = String(args?.projectName);
    const compileDir = path.join("/tmp/oo-compile", projectName);
    const customLog = args?.logFile ? path.basename(String(args.logFile)) : null;

    const candidateLogs = [
      ...(customLog ? [path.join(compileDir, customLog)] : []),
      path.join(compileDir, "compile.log"),
      path.join(compileDir, "main.log"),
    ];

    if (!customLog && fs.existsSync(compileDir)) {
      try {
        const extraLogs = fs.readdirSync(compileDir)
          .filter((f) => f.endsWith(".log") && f !== "compile.log" && f !== "main.log")
          .map((f) => path.join(compileDir, f));
        candidateLogs.push(...extraLogs);
      } catch {}
    }

    let logText = "";
    let resolvedLogFile = "";
    for (const cand of candidateLogs) {
      if (fs.existsSync(cand)) {
        logText = fs.readFileSync(cand, "utf-8");
        resolvedLogFile = path.basename(cand);
        break;
      }
    }

    if (!logText) {
      return { log: "No compilation log available for this project. Compile the project first.", totalLines: 0 };
    }

    const filtered = filterCompilationLog(logText, {
      lines: args?.lines ? parseInt(String(args.lines), 10) : undefined,
      startLine: args?.startLine ? parseInt(String(args.startLine), 10) : undefined,
      endLine: args?.endLine ? parseInt(String(args.endLine), 10) : undefined,
      errorsOnly: Boolean(args?.errorsOnly),
      warningsOnly: Boolean(args?.warningsOnly),
      grep: args?.grep ? String(args.grep) : undefined,
      maxOutputLines: args?.maxOutputLines ? parseInt(String(args.maxOutputLines), 10) : undefined,
    });

    return {
      logFile: resolvedLogFile,
      log: filtered.log,
      totalLines: filtered.totalLines,
      returnedLines: filtered.returnedLines,
      truncated: filtered.truncated,
    };
  }

  if (name === "get_word_count") {
    const projectName = String(args?.projectName);
    const mainFile = args?.mainFile ? String(args.mainFile) : undefined;
    try {
      const resp = await fetch(`${getInternalAppUrl()}/api/projects/${encodeURIComponent(projectName)}/wordcount`, {
        method: "POST",
        headers: buildInternalHeaders(),
        body: JSON.stringify(mainFile ? { mainFile } : {}),
      });
      if (resp.ok) {
        return await resp.json();
      }
    } catch {}

    // Local fallback when Next.js server isn't listening on INTERNAL_APP_URL
    const projectDir = path.join(getProjectsDir(), projectName);
    const settings = readProjectSettings(projectName, getProjectsDir());
    const targetFile =
      mainFile ||
      (settings?.compileTarget === "root" && settings?.rootFile ? settings.rootFile : settings?.mainFile) ||
      "main.tex";
    const fullPath = resolveSafePath(projectName, targetFile);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`File not found: ${targetFile} in ${projectName}`);
    }
    const texcountBin = await findBinaryPath("texcount");
    if (texcountBin) {
      const detailRes = await execFileAsync(texcountBin, ["-inc", "-sum", "-brief", path.basename(fullPath)], {
        cwd: path.dirname(fullPath),
      });
      const sumRes = await execFileAsync(texcountBin, ["-inc", "-sum", "-1", path.basename(fullPath)], {
        cwd: path.dirname(fullPath),
      }).catch(() => ({ stdout: "" }));
      const parsed = parseTexcountOutput(detailRes.stdout, sumRes.stdout);
      return {
        ok: true,
        method: "texcount",
        mainFile: targetFile,
        ...parsed,
        detail: detailRes.stdout.trim(),
        projectDir,
      };
    }
    const content = fs.readFileSync(fullPath, "utf-8");
    const counts = countLatexWordsFallback(content);
    return { ok: true, method: "builtin", mainFile: targetFile, ...counts };
  }

  throw new Error(`Unknown compile tool: ${name}`);
}
