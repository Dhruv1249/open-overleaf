import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { createTransferTicket } from "@/lib/transfer-token";

/**
 * POST /api/projects/[name]/share
 * Generates a signed read-only share ticket URL (share-pdf or share-project).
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
    if (!fs.existsSync(projectDir)) {
      return NextResponse.json({ ok: false, error: `Project "${project}" not found` }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const mode = body.mode === "pdf" ? "share-pdf" : "share-project";
    const expiresInHours = Math.min(Math.max(Number(body.expiresInHours) || 168, 1), 720);
    const settings = readProjectSettings(project, getRepoRoot());
    const mainFile = body.mainFile || settings?.mainFile || "main.tex";

    const { ticket, expiresAt } = createTransferTicket(
      { action: mode, project, mainFile },
      expiresInHours * 3600
    );

    const origin = req.headers.get("x-forwarded-proto") && req.headers.get("host")
      ? `${req.headers.get("x-forwarded-proto")}://${req.headers.get("host")}`
      : req.nextUrl.origin;

    return NextResponse.json({
      ok: true,
      mode,
      ticket,
      shareUrl: `${origin}/share/${ticket}`,
      sharePath: `/share/${ticket}`,
      rawPdfUrl: `${origin}/api/transfer/${ticket}${mode === "share-project" ? "?pdf=1" : ""}`,
      expiresInHours,
      expiresAt,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
