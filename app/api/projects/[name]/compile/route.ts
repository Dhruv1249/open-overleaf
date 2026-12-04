import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import {
  cleanBuildArtifactsInDir,
  detectAvailableEngines,
  findBinaryPath,
  resolveCompileEngine,
  syncProjectDirIncremental,
} from "@/lib/latex-engine";
import { parseLatexDiagnostics } from "@/lib/latex-diagnostics";
import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import path from "path";

const activeCompileProcesses = new Map<string, { proc: ChildProcess; aborted: boolean }>();

function runCompileProcess(
  project: string,
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<{ stdout: string; stderr: string; code: number; aborted: boolean }> {
  const existing = activeCompileProcesses.get(project);
  if (existing) {
    existing.aborted = true;
    try { existing.proc.kill("SIGKILL"); } catch {}
    activeCompileProcesses.delete(project);
  }

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const proc = spawn(cmd, args, {
      cwd,
      env: { ...process.env, PATH: `/usr/bin:/usr/local/bin:${process.env.PATH}` },
    });
    const entry = { proc, aborted: false };
    activeCompileProcesses.set(project, entry);

    const timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
    }, timeoutMs);

    proc.stdout.on("data", (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (activeCompileProcesses.get(project)?.proc === proc) {
        activeCompileProcesses.delete(project);
      }
      resolve({ stdout, stderr, code: code ?? 1, aborted: entry.aborted });
    });
  });
}

/**
 * Resolves the generated PDF path across workDir and subdirectories, mirroring to workDir root if needed.
 */
function resolveCompiledPdfPath(workDir: string, mainFile: string): string | null {
  const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
  const rootPdf = path.join(workDir, pdfName);
  const relDirPdf = path.join(workDir, path.dirname(mainFile), pdfName);

  if (fs.existsSync(relDirPdf)) {
    if (relDirPdf !== rootPdf) {
      try { fs.copyFileSync(relDirPdf, rootPdf); } catch {}
    }
    return rootPdf;
  }
  if (fs.existsSync(rootPdf)) {
    if (relDirPdf !== rootPdf) {
      try {
        fs.mkdirSync(path.dirname(relDirPdf), { recursive: true });
        fs.copyFileSync(rootPdf, relDirPdf);
      } catch {}
    }
    return rootPdf;
  }
  return null;
}

/**
 * POST /api/projects/[name]/compile
 * Compiles a LaTeX project incrementally (or from scratch when cleanFirst=true)
 * with auto-detected engine, .overleaf.json settings support, and structured diagnostics.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;

  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  const body = await req.json().catch(() => ({}));
  const repoRoot = getRepoRoot();

  let projectSourceDir: string;
  try {
    projectSourceDir = resolveSafeProjectPath(project, "");
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }

  const projectSettings = readProjectSettings(project, repoRoot);
  const mainFile: string = body.mainFile || projectSettings?.mainFile || "main.tex";
  const requestedEngine: string = body.engine || projectSettings?.engine || "auto";
  const cleanFirst = Boolean(body.cleanFirst);
  const shellEscape = body.shellEscape !== undefined ? Boolean(body.shellEscape) : Boolean(projectSettings?.shellEscape);
  const haltOnError = body.haltOnError !== undefined ? Boolean(body.haltOnError) : Boolean(projectSettings?.haltOnError);
  const draftMode = body.draftMode !== undefined ? Boolean(body.draftMode) : Boolean(projectSettings?.draftMode);

  const availableEngines = await detectAvailableEngines();
  if (availableEngines.length === 0) {
    return NextResponse.json({
      ok: false,
      error: "No LaTeX compiler found. Install TeX Live (pdflatex/xelatex/lualatex).",
    }, { status: 503 });
  }

  const workDir = `/tmp/oo-compile/${project}`;
  const startTime = Date.now();

  try {
    if (cleanFirst) {
      cleanBuildArtifactsInDir(workDir, { removePdf: true });
    }

    syncProjectDirIncremental(projectSourceDir, workDir);

    const overrides: { path: string; content: string }[] = Array.isArray(body.overrides) ? body.overrides : [];
    for (const ov of overrides) {
      if (!ov?.path || typeof ov.content !== "string") continue;
      const safeTarget = path.resolve(workDir, ov.path);
      if (!safeTarget.startsWith(path.resolve(workDir) + path.sep)) continue;
      fs.mkdirSync(path.dirname(safeTarget), { recursive: true });
      fs.writeFileSync(safeTarget, ov.content, "utf8");
    }

    const mainFilePath = path.resolve(workDir, mainFile);
    if (!mainFilePath.startsWith(path.resolve(workDir) + path.sep) || !fs.existsSync(mainFilePath)) {
      return NextResponse.json({
        ok: false,
        error: `Main file "${mainFile}" not found in project "${project}".`,
      }, { status: 404 });
    }

    const engine = resolveCompileEngine({
      requestedEngine,
      projectSettings,
      projectDir: workDir,
      mainFile,
      availableEngines,
    });
    const enginePath = (await findBinaryPath(engine)) || `/usr/bin/${engine}`;
    const latexmkPath = await findBinaryPath("latexmk");

    const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
    const pdfPath = path.join(workDir, pdfName);
    const subDirPdfPath = path.join(path.dirname(mainFilePath), pdfName);
    try { if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath); } catch {}
    try { if (fs.existsSync(subDirPdfPath)) fs.unlinkSync(subDirPdfPath); } catch {}

    const mainDir = path.dirname(mainFilePath);
    const mainBase = path.basename(mainFile);
    const isSubdirMain = mainDir !== path.resolve(workDir);

    const extraTeXFlags: string[] = [
      "-interaction=nonstopmode",
      "-file-line-error",
      "-synctex=1",
    ];
    if (shellEscape) extraTeXFlags.push("-shell-escape");
    if (haltOnError) extraTeXFlags.push("-halt-on-error");
    if (draftMode) extraTeXFlags.push("-draftmode");

    let result: { stdout: string; stderr: string; code: number; aborted: boolean };
    let method: "latexmk" | "direct" = "direct";

    if (latexmkPath) {
      method = "latexmk";
      const engineFlag =
        engine === "xelatex"
          ? "-xelatex"
          : engine === "lualatex"
            ? "-lualatex"
            : "-pdf";

      const latexmkArgs = [
        engineFlag,
        ...extraTeXFlags,
      ];
      if (isSubdirMain) {
        latexmkArgs.push("-cd", mainFile);
      } else {
        latexmkArgs.push(`-output-directory=${workDir}`, mainBase);
      }

      result = await runCompileProcess(project, latexmkPath, latexmkArgs, workDir, 120_000);
    } else {
      const directArgs = [...extraTeXFlags, `-output-directory=${mainDir}`, mainBase];
      result = await runCompileProcess(project, enginePath, directArgs, mainDir, 60_000);
      if (!result.aborted && result.code === 0) {
        const secondPass = await runCompileProcess(project, enginePath, directArgs, mainDir, 60_000);
        result = {
          stdout: result.stdout + "\n" + secondPass.stdout,
          stderr: result.stderr + "\n" + secondPass.stderr,
          code: secondPass.code,
          aborted: secondPass.aborted,
        };
      }
    }

    if (result.aborted) {
      return NextResponse.json({
        ok: false,
        aborted: true,
        engine,
        method,
        error: "Compilation cancelled",
        log: (result.stdout + "\n" + result.stderr).trim(),
      }, { status: 409 });
    }

    const log = (result.stdout + "\n" + result.stderr).trim();

    // Persist compile log for get_compilation_log
    try {
      fs.writeFileSync(path.join(workDir, "compile.log"), log, "utf-8");
    } catch {}

    const resolvedPdf = draftMode ? null : resolveCompiledPdfPath(workDir, mainFile);
    const parsed = parseLatexDiagnostics(log, 100);
    const durationMs = Date.now() - startTime;

    if (!draftMode && !resolvedPdf) {
      return NextResponse.json({
        ok: false,
        engine,
        method,
        durationMs,
        error: "Compilation failed",
        errors: parsed.errors,
        warnings: parsed.warnings,
        totalErrors: parsed.totalErrors,
        totalWarnings: parsed.totalWarnings,
        log,
      }, { status: 422 });
    }

    if (draftMode && result.code !== 0) {
      return NextResponse.json({
        ok: false,
        engine,
        method,
        draftMode: true,
        durationMs,
        error: "Draft check failed",
        errors: parsed.errors,
        warnings: parsed.warnings,
        totalErrors: parsed.totalErrors,
        totalWarnings: parsed.totalWarnings,
        log,
      }, { status: 422 });
    }

    return NextResponse.json({
      ok: true,
      engine,
      method,
      draftMode,
      durationMs,
      pdfFile: pdfName,
      errors: parsed.totalErrors,
      warnings: parsed.totalWarnings,
      diagnostics: parsed,
      log,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

/**
 * DELETE /api/projects/[name]/compile
 * Cancels an active compilation process for the project (or cleans build cache if ?clean=1).
 */
export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  const url = new URL(req.url);
  const cleanOnly = url.searchParams.get("clean") === "1";

  const active = activeCompileProcesses.get(project);
  let cancelled = false;
  if (active) {
    active.aborted = true;
    try { active.proc.kill("SIGKILL"); } catch {}
    activeCompileProcesses.delete(project);
    cancelled = true;
  }

  let removedFiles: string[] = [];
  if (cleanOnly || url.searchParams.get("removePdf") === "1") {
    const workDir = `/tmp/oo-compile/${project}`;
    removedFiles = cleanBuildArtifactsInDir(workDir, {
      removePdf: url.searchParams.get("removePdf") === "1",
    });
  }

  return NextResponse.json({
    ok: true,
    cancelled,
    cleanedCount: removedFiles.length,
    cleanedFiles: removedFiles,
  });
}
