import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { commitPullAndPush, getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings, writeProjectSettings } from "@/lib/project-settings";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  try {
    resolveSafeProjectPath(project, "");
    const settings = readProjectSettings(project, getRepoRoot());
    return NextResponse.json({ ok: true, settings });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
}

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  const body = await req.json().catch(() => ({}));
  if (!body.settings || typeof body.settings !== "object") {
    return NextResponse.json({ ok: false, error: "settings object required" }, { status: 400 });
  }

  try {
    resolveSafeProjectPath(project, "");
    let savedSettings: any = null;
    await commitPullAndPush(`chore: update .overleaf.json for ${project}`, () => {
      savedSettings = writeProjectSettings(project, body.settings, getRepoRoot());
    });
    return NextResponse.json({ ok: true, settings: savedSettings });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
