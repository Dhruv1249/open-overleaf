import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { commitPullAndPush, getRepoRoot, resolveSafeProjectPath, writeLocalFileBuffer } from "@/lib/git";
import { detectEngineFromSource, detectMainTexFile } from "@/lib/latex-engine";
import { writeProjectSettings } from "@/lib/project-settings";
import { extractZipBuffer, normalizeExtractedZipEntries } from "@/lib/zip";
import fs from "fs";
import path from "path";

/**
 * POST /api/projects/import-zip
 * Creates a new LaTeX project from an uploaded .zip archive, auto-detecting mainFile and engine.
 */
export async function POST(req: NextRequest) {
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  try {
    const formData = await req.formData();
    const file = (formData.get("file") || formData.get("files")) as File | null;
    if (!file) {
      return NextResponse.json({ ok: false, error: "ZIP file is required" }, { status: 400 });
    }

    const rawName = String(formData.get("name") || file.name.replace(/\.zip$/i, "") || "").trim();
    const safeName = rawName.replace(/[^a-zA-Z0-9_\-. ]/g, "").trim();
    if (!safeName) {
      return NextResponse.json({ ok: false, error: "Invalid project name" }, { status: 400 });
    }

    const description = String(formData.get("description") || "").trim();
    const projectPath = resolveSafeProjectPath(safeName, "");
    if (fs.existsSync(projectPath)) {
      return NextResponse.json({ ok: false, error: `Project "${safeName}" already exists.` }, { status: 409 });
    }

    const zipBuffer = Buffer.from(await file.arrayBuffer());
    const rawEntries = extractZipBuffer(zipBuffer);
    const normalized = normalizeExtractedZipEntries(rawEntries, { stripSingleRoot: true });
    if (normalized.length === 0) {
      return NextResponse.json({ ok: false, error: "ZIP archive contains no valid files" }, { status: 400 });
    }

    const repoRoot = getRepoRoot();
    let detectedMain = "main.tex";
    let detectedEngine = "auto";

    await commitPullAndPush(`feat: import project ${safeName} from zip`, () => {
      fs.mkdirSync(projectPath, { recursive: true });
      for (const entry of normalized) {
        const abs = resolveSafeProjectPath(safeName, entry.path);
        writeLocalFileBuffer(abs, entry.data);
      }

      detectedMain = detectMainTexFile(projectPath);
      detectedEngine = detectEngineFromSource(projectPath, detectedMain) || "auto";

      if (!fs.existsSync(path.join(projectPath, ".overleaf.json"))) {
        writeProjectSettings(
          safeName,
          {
            description,
            branch: process.env.DEFAULT_BRANCH || "main",
            engine: detectedEngine,
            mode: "debounced",
            autoSaveSeconds: 3,
            compileTarget: "root",
            mainFile: detectedMain,
            rootFile: detectedMain,
          },
          repoRoot
        );
      }
    });

    return NextResponse.json({
      ok: true,
      name: safeName,
      fileCount: normalized.length,
      mainFile: detectedMain,
      engine: detectedEngine,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
}
