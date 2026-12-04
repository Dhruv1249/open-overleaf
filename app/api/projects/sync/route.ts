import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { syncFromRemote } from "@/lib/git";

/**
 * POST /api/projects/sync
 * Pulls external commits from origin/<branch> and pushes any unpushed local commits.
 */
export async function POST(req: NextRequest) {
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  const result = await syncFromRemote();
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
