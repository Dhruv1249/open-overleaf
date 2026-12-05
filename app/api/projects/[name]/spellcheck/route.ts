import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveSafeProjectPath } from "@/lib/git";
import { spellcheckLatexText } from "@/lib/spellcheck";

/**
 * POST /api/projects/[name]/spellcheck
 * Runs LaTeX-aware English spellcheck against supplied source content.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    resolveSafeProjectPath(project, "");

    const body = await req.json().catch(() => ({}));
    const content = typeof body.content === "string" ? body.content : "";
    if (!content) {
      return NextResponse.json({ ok: true, engine: "unavailable", issues: [] });
    }

    const result = spellcheckLatexText(content);
    return NextResponse.json(result);
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 400 });
  }
}
