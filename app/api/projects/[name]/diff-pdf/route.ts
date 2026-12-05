import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { compileDiffPdf } from "@/lib/latex-diff";

function getDiffWorkDir(project: string): string {
  return `/tmp/oo-preview/${project}-diff`;
}

/**
 * POST /api/projects/[name]/diff-pdf
 * Generates a redline PDF comparing two Git revisions of a .tex file (standalone or \input subfile).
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
    const mainFile = String(body.mainFile || settings?.rootFile || settings?.mainFile || "main.tex").replace(/^\/+/, "");
    const filePath = String(body.filePath || mainFile).replace(/^\/+/, "");

    if (!oldSha || !/^[a-zA-Z0-9._\-/~^]+$/.test(oldSha)) {
      return NextResponse.json({ ok: false, error: "Valid oldSha revision is required" }, { status: 400 });
    }
    if (newSha !== "WORKING" && !/^[a-zA-Z0-9._\-/~^]+$/.test(newSha)) {
      return NextResponse.json({ ok: false, error: "Invalid newSha revision" }, { status: 400 });
    }

    resolveSafeProjectPath(project, filePath);

    const result = await compileDiffPdf({
      repoRoot,
      projectDir,
      projectName: project,
      oldSha,
      newSha,
      filePath,
      mainFile,
      requestedEngine: body.engine,
      projectSettings: settings,
    });

    return NextResponse.json({
      ok: true,
      project,
      filePath,
      oldSha,
      newSha,
      engine: result.engine,
      diffMethod: result.diffMethod,
      compiledEntry: result.compiledEntry,
      pdfUrl: `/api/projects/${encodeURIComponent(project)}/diff-pdf?t=${Date.now()}`,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}

/**
 * GET /api/projects/[name]/diff-pdf
 * Streams the most recently generated redline diff PDF for a project.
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
