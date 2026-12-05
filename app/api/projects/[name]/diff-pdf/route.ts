import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { detectAvailableEngines, findBinaryPath, resolveCompileEngine, syncProjectDirIncremental } from "@/lib/latex-engine";

const execFileAsync = promisify(execFile);

function getDiffWorkDir(project: string): string {
  return `/tmp/oo-preview/${project}-diff`;
}

/**
 * POST /api/projects/[name]/diff-pdf
 * Generates a redline PDF comparing two Git revisions of a .tex file via `latexdiff`.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    const projectDir = resolveSafeProjectPath(project, "");
    const repoRoot = getRepoRoot();
    const settings = readProjectSettings(project, repoRoot);

    const body = await req.json().catch(() => ({}));
    const oldSha = String(body.oldSha || "").trim();
    const newSha = typeof body.newSha === "string" && body.newSha.trim() ? body.newSha.trim() : "WORKING";
    const filePath = String(body.filePath || settings?.mainFile || "main.tex").replace(/^\/+/, "");

    if (!oldSha || !/^[a-zA-Z0-9._\-/~^]+$/.test(oldSha)) {
      return NextResponse.json({ ok: false, error: "Valid oldSha revision is required" }, { status: 400 });
    }
    if (newSha !== "WORKING" && !/^[a-zA-Z0-9._\-/~^]+$/.test(newSha)) {
      return NextResponse.json({ ok: false, error: "Invalid newSha revision" }, { status: 400 });
    }

    resolveSafeProjectPath(project, filePath);
    const latexdiffBin = await findBinaryPath("latexdiff");
    if (!latexdiffBin) {
      return NextResponse.json(
        { ok: false, error: "latexdiff is not installed on the server (install texlive-extra-utils)." },
        { status: 503 }
      );
    }

    const relGitPath = path.posix.join(project, filePath.replace(/\\/g, "/"));
    const { stdout: oldContent } = await execFileAsync("git", ["show", `${oldSha}:${relGitPath}`], {
      cwd: repoRoot,
      maxBuffer: 10 * 1024 * 1024,
    });

    let newContent: string;
    if (newSha === "WORKING") {
      const currentAbs = resolveSafeProjectPath(project, filePath);
      if (!fs.existsSync(currentAbs)) {
        return NextResponse.json({ ok: false, error: `File "${filePath}" not found in workspace` }, { status: 404 });
      }
      newContent = fs.readFileSync(currentAbs, "utf-8");
    } else {
      const { stdout } = await execFileAsync("git", ["show", `${newSha}:${relGitPath}`], {
        cwd: repoRoot,
        maxBuffer: 10 * 1024 * 1024,
      });
      newContent = stdout;
    }

    const workDir = getDiffWorkDir(project);
    fs.mkdirSync(workDir, { recursive: true });
    syncProjectDirIncremental(projectDir, workDir);

    const oldTmp = path.join(workDir, "__oo_diff_old.tex");
    const newTmp = path.join(workDir, "__oo_diff_new.tex");
    const diffDir = path.dirname(path.resolve(workDir, filePath));
    fs.mkdirSync(diffDir, { recursive: true });
    const diffTexPath = path.join(diffDir, "__oo_diff.tex");
    const diffPdfInDir = path.join(diffDir, "__oo_diff.pdf");
    const rootDiffPdf = path.join(workDir, "diff.pdf");

    fs.writeFileSync(oldTmp, oldContent, "utf-8");
    fs.writeFileSync(newTmp, newContent, "utf-8");

    const { stdout: diffSource } = await execFileAsync(
      latexdiffBin,
      ["--flatten", oldTmp, newTmp],
      { cwd: workDir, maxBuffer: 20 * 1024 * 1024, timeout: 25000 }
    ).catch(() =>
      execFileAsync(latexdiffBin, [oldTmp, newTmp], {
        cwd: workDir,
        maxBuffer: 20 * 1024 * 1024,
        timeout: 25000,
      })
    );

    fs.writeFileSync(diffTexPath, diffSource, "utf-8");

    const availableEngines = await detectAvailableEngines();
    if (availableEngines.length === 0) {
      return NextResponse.json({ ok: false, error: "No LaTeX compiler installed" }, { status: 503 });
    }

    const engine = resolveCompileEngine({
      requestedEngine: body.engine || settings?.engine || "auto",
      projectSettings: settings,
      projectDir: workDir,
      mainFile: filePath,
      availableEngines,
    });
    const latexmkBin = await findBinaryPath("latexmk");
    const compileCwd = diffDir;

    try {
      if (latexmkBin) {
        const flag = engine === "xelatex" ? "-xelatex" : engine === "lualatex" ? "-lualatex" : "-pdf";
        await execFileAsync(latexmkBin, [flag, "-interaction=nonstopmode", "-f", "__oo_diff.tex"], {
          cwd: compileCwd,
          timeout: 60000,
        }).catch(() => {});
      } else {
        const bin = (await findBinaryPath(engine)) || `/usr/bin/${engine}`;
        await execFileAsync(bin, ["-interaction=nonstopmode", "__oo_diff.tex"], {
          cwd: compileCwd,
          timeout: 45000,
        }).catch(() => {});
        await execFileAsync(bin, ["-interaction=nonstopmode", "__oo_diff.tex"], {
          cwd: compileCwd,
          timeout: 45000,
        }).catch(() => {});
      }
    } catch {}

    if (!fs.existsSync(diffPdfInDir)) {
      const logPath = path.join(compileCwd, "__oo_diff.log");
      const logTail = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf-8").slice(-2000)
        : "No compilation log available.";
      return NextResponse.json(
        { ok: false, error: "latexdiff PDF compilation produced no PDF", logTail },
        { status: 500 }
      );
    }

    fs.copyFileSync(diffPdfInDir, rootDiffPdf);

    return NextResponse.json({
      ok: true,
      project,
      filePath,
      oldSha,
      newSha,
      engine,
      pdfUrl: `/api/projects/${encodeURIComponent(project)}/diff-pdf?t=${Date.now()}`,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}

/**
 * GET /api/projects/[name]/diff-pdf
 * Streams the most recently generated latexdiff redline PDF for a project.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    resolveSafeProjectPath(project, "");

    const diffPdf = path.join(getDiffWorkDir(project), "diff.pdf");
    if (!fs.existsSync(diffPdf)) {
      return NextResponse.json({ ok: false, error: "No diff PDF generated yet" }, { status: 404 });
    }

    const data = fs.readFileSync(diffPdf);
    return new NextResponse(new Uint8Array(data), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${project}-redline-diff.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
