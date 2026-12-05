import { NextResponse, NextRequest } from "next/server";
import { listProjects, resolveSafeProjectPath, commitPullAndPush, getRepoRoot } from "@/lib/git";
import { requireSession } from "@/lib/session";
import { readProjectSettings, writeProjectSettings } from "@/lib/project-settings";
import fs from "fs";
import path from "path";

export async function GET(req: Request) {
  try {
    const authResult = requireSession(req);
    if ("error" in authResult) return authResult.error;

    const repoRoot = getRepoRoot();
    const projects = listProjects().map((name) => {
      const manifest = readProjectSettings(name, repoRoot);
      return { name, manifest };
    });

    return NextResponse.json({ projects });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || String(error) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const body = await req.json();
    const { name, description = "" } = body;
    if (!name || typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ ok: false, error: "name is required" }, { status: 400 });
    }

    const safeName = name.trim().replace(/[^a-zA-Z0-9_\-. ]/g, "").trim();
    if (!safeName) {
      return NextResponse.json({ ok: false, error: "invalid project name" }, { status: 400 });
    }

    const projectPath = resolveSafeProjectPath(safeName, "");
    if (fs.existsSync(projectPath)) {
      return NextResponse.json({ ok: false, error: `Project "${safeName}" already exists.` }, { status: 409 });
    }

    const gitkeepPath = path.join(projectPath, ".gitkeep");
    const repoRoot = getRepoRoot();

    await commitPullAndPush(`feat: create project ${safeName}`, () => {
      fs.mkdirSync(projectPath, { recursive: true });
      writeProjectSettings(
        safeName,
        {
          description,
          branch: process.env.DEFAULT_BRANCH || "main",
          engine: "auto",
          mode: "debounced",
          autoSaveSeconds: 3,
          compileTarget: "root",
          mainFile: "main.tex",
        },
        repoRoot
      );
      fs.writeFileSync(gitkeepPath, "", "utf-8");
    });

    return NextResponse.json({ ok: true, name: safeName });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const url = new URL(req.url);
    const name = url.searchParams.get("name");
    if (!name) {
      return NextResponse.json({ ok: false, error: "name query required" }, { status: 400 });
    }

    const projectPath = resolveSafeProjectPath(name, "");

    await commitPullAndPush(`chore: delete project ${name}`, () => {
      if (fs.existsSync(projectPath)) {
        fs.rmSync(projectPath, { recursive: true, force: true });
      }
    });

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
