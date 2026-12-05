import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { buildArxivSubmissionBundle } from "@/lib/arxiv-bundler";

/**
 * GET /api/projects/[name]/export-arxiv?stripComments=0|1
 * Packages a clean camera-ready / arXiv submission ZIP containing .tex, .bbl, styles, and referenced figures.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    const projectDir = resolveSafeProjectPath(project, "");
    const settings = readProjectSettings(project, getRepoRoot());
    const url = new URL(req.url);
    const mainFile = url.searchParams.get("mainFile") || settings?.rootFile || settings?.mainFile || "main.tex";
    const stripComments = url.searchParams.get("stripComments") === "1";

    const bundle = buildArxivSubmissionBundle({
      projectDir,
      projectName: project,
      mainFile,
      compileDir: `/tmp/oo-compile/${project}`,
      stripComments,
    });

    return new NextResponse(new Uint8Array(bundle.buffer), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(bundle.buffer.length),
        "Content-Disposition": `attachment; filename="${bundle.filename}"`,
        "X-Arxiv-Has-Bbl": bundle.hasBbl ? "true" : "false",
        "X-Arxiv-File-Count": String(bundle.includedFiles.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 400 });
  }
}
