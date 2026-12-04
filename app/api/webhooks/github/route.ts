import { NextRequest, NextResponse } from "next/server";
import { syncFromRemote } from "@/lib/git";
import crypto from "crypto";

/**
 * POST /api/webhooks/github
 * Optional GitHub push webhook endpoint for instant synchronization when external clones push commits.
 * Verified via GITHUB_WEBHOOK_SECRET (X-Hub-Signature-256).
 */
export async function POST(req: NextRequest) {
  const secret = (process.env.GITHUB_WEBHOOK_SECRET || "").trim();
  const rawBody = Buffer.from(await req.arrayBuffer());

  if (secret) {
    const signature = (req.headers.get("x-hub-signature-256") || "").trim();
    const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return NextResponse.json({ ok: false, error: "Invalid webhook signature" }, { status: 401 });
    }
  } else {
    return NextResponse.json({ ok: false, error: "GITHUB_WEBHOOK_SECRET is not configured" }, { status: 403 });
  }

  const event = req.headers.get("x-github-event") || "";
  if (event === "ping") {
    return NextResponse.json({ ok: true, pong: true });
  }

  const result = await syncFromRemote();
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
