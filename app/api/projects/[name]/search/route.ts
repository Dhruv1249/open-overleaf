import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveSafeProjectPath } from "@/lib/git";
import { searchInProjectDir } from "@/lib/project-search";

/**
 * POST /api/projects/[name]/search
 * Searches across text, LaTeX, BibTeX, and Mermaid files in a project.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    const query = typeof body.query === "string" ? body.query : "";
    const isRegex = Boolean(body.isRegex);
    const caseSensitive = Boolean(body.caseSensitive);

    const projectDir = resolveSafeProjectPath(project, "");
    const result = searchInProjectDir({
      projectDir,
      query,
      isRegex,
      caseSensitive,
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 400 });
  }
}
