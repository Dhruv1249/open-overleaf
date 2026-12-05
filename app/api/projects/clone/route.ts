import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { requireSession } from "@/lib/session";
import { commitPullAndPush, getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { createProjectFromTemplateOrClone, type StarterTemplateId } from "@/lib/project-templates";

/**
 * POST /api/projects/clone
 * Creates a new project from a starter template (blank, article, ieee, llncs, beamer, resume)
 * or by cloning an existing project cleanly without compiled artifacts.
 */
export async function POST(req: NextRequest) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const body = await req.json().catch(() => ({}));
    const rawName = typeof body.name === "string" ? body.name : "";
    const safeName = rawName.trim().replace(/[^a-zA-Z0-9_\-. ]/g, "").trim();
    if (!safeName) {
      return NextResponse.json({ ok: false, error: "Valid project name is required" }, { status: 400 });
    }

    const targetDir = resolveSafeProjectPath(safeName, "");
    if (fs.existsSync(targetDir)) {
      return NextResponse.json({ ok: false, error: `Project "${safeName}" already exists.` }, { status: 409 });
    }

    const sourceProject = typeof body.sourceProject === "string" && body.sourceProject.trim()
      ? body.sourceProject.trim()
      : undefined;
    const templateId = (typeof body.template === "string" ? body.template.trim() : "blank") as StarterTemplateId;
    const description = typeof body.description === "string" ? body.description.trim() : "";

    if (sourceProject) {
      const sourceDir = resolveSafeProjectPath(sourceProject, "");
      if (!fs.existsSync(sourceDir)) {
        return NextResponse.json({ ok: false, error: `Source project "${sourceProject}" not found` }, { status: 404 });
      }
    }

    const repoRoot = getRepoRoot();
    let created = { fileCount: 0, mainFile: "main.tex", engine: "pdflatex" };
    const commitMsg = sourceProject
      ? `feat: clone project ${sourceProject} -> ${safeName}`
      : `feat: create ${templateId} project ${safeName}`;

    await commitPullAndPush(commitMsg, () => {
      created = createProjectFromTemplateOrClone({
        repoRoot,
        targetName: safeName,
        sourceProject,
        templateId,
        description,
      });
    });

    return NextResponse.json({
      ok: true,
      name: safeName,
      ...created,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
