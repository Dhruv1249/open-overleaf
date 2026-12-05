import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { auditLatexProject } from "@/lib/project-audit";

/**
 * GET /api/projects/[name]/audit
 * Runs pre-flight static and build-log checks across a LaTeX project.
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
    const mainFile = url.searchParams.get("mainFile") || settings?.mainFile || "main.tex";

    const report = auditLatexProject({
      projectDir,
      projectName: project,
      mainFile,
      compileDir: `/tmp/oo-compile/${project}`,
    });

    return NextResponse.json(report);
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
