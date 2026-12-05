import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveSafeProjectPath } from "@/lib/git";
import { indexProjectSymbols } from "@/lib/project-symbols";

/**
 * GET /api/projects/[name]/symbols
 * Returns indexed labels, BibTeX citations, user macros, and file paths for IDE autocomplete.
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
    const index = indexProjectSymbols(projectDir);

    return NextResponse.json({
      ok: true,
      project,
      ...index,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
