import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import { requireSession } from "@/lib/session";
import { commitPullAndPush, getRepoRoot, resolveSafeProjectPath } from "@/lib/git";

const execFileAsync = promisify(execFile);

/**
 * GET /api/projects/[name]/checkpoints
 * Lists recent Git commits touching this project (and associated milestone tags).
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
    const repoRoot = getRepoRoot();
    const relProject = path.relative(repoRoot, projectDir);
    const url = new URL(req.url);
    const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "30", 10), 1), 60);

    const tagMap: Record<string, string[]> = {};
    try {
      const tagFormat = "%(refname:short)%09%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)";
      const { stdout: tagOut } = await execFileAsync("git", ["tag", "-l", `--format=${tagFormat}`], { cwd: repoRoot });
      for (const line of tagOut.trim().split("\n").filter(Boolean)) {
        const [tName, tSha] = line.split("\t");
        if (tSha) {
          if (!tagMap[tSha]) tagMap[tSha] = [];
          tagMap[tSha].push(tName);
        }
      }
    } catch {}

    const { stdout } = await execFileAsync(
      "git",
      ["log", `-${limit}`, "--pretty=format:%H%x09%h%x09%an%x09%ad%x09%s", "--date=iso", "--", relProject],
      { cwd: repoRoot }
    );

    const checkpoints = stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha, shortSha, author, date, ...msgParts] = line.split("\t");
        const message = msgParts.join("\t");
        const tags = tagMap[sha] || [];
        return {
          sha,
          shortSha,
          author,
          date,
          message,
          isCheckpoint: message.toLowerCase().startsWith("checkpoint:") || tags.length > 0,
          tags,
        };
      });

    return NextResponse.json({ ok: true, checkpoints });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}

/**
 * POST /api/projects/[name]/checkpoints
 * Creates a named checkpoint tag or rolls the project directory back to a given commit/tag.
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
    const relProject = path.relative(repoRoot, projectDir);
    const body = await req.json().catch(() => ({}));
    const action = body.action === "rollback" ? "rollback" : "create";

    if (action === "rollback") {
      const checkpointId = String(body.checkpointId || "").trim();
      if (!checkpointId || !/^[a-zA-Z0-9._\-/]+$/.test(checkpointId)) {
        return NextResponse.json({ ok: false, error: "Valid checkpointId or tag is required" }, { status: 400 });
      }
      await execFileAsync("git", ["rev-parse", "--verify", checkpointId], { cwd: repoRoot });

      await commitPullAndPush(`rollback: restore ${project} to ${checkpointId}`, async () => {
        await execFileAsync("git", ["checkout", checkpointId, "--", relProject], { cwd: repoRoot });
      });

      const compileDir = path.join("/tmp/oo-compile", project);
      if (fs.existsSync(compileDir)) {
        try {
          fs.rmSync(compileDir, { recursive: true, force: true });
        } catch {}
      }

      return NextResponse.json({ ok: true, restoredCheckpoint: checkpointId });
    }

    const description = String(body.description || "Manual checkpoint").trim();
    const customTag = typeof body.tag === "string" && body.tag.trim()
      ? body.tag.trim().replace(/[^a-zA-Z0-9_\-.]/g, "_")
      : `ckpt_${project}_${Date.now()}`;

    await commitPullAndPush(`checkpoint: ${description}`);
    const { stdout: shaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
    const commitSha = shaOut.trim();

    try {
      await execFileAsync("git", ["tag", "-a", customTag, "-m", description], { cwd: repoRoot });
    } catch {}

    return NextResponse.json({
      ok: true,
      tag: customTag,
      commitSha,
      description,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
