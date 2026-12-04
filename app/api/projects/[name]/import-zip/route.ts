import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { commitPullAndPush, resolveSafeProjectPath, writeLocalFileBuffer } from "@/lib/git";
import { extractZipBuffer, normalizeExtractedZipEntries } from "@/lib/zip";
import fs from "fs";
import path from "path";

/**
 * POST /api/projects/[name]/import-zip
 * Extracts an uploaded .zip archive into an existing project in a single atomic Git commit.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  try {
    const projectDir = resolveSafeProjectPath(project, "");
    if (!fs.existsSync(projectDir)) {
      return NextResponse.json({ ok: false, error: `Project "${project}" not found` }, { status: 404 });
    }

    const contentType = req.headers.get("content-type") || "";
    let zipBuffer: Buffer;
    let targetDir = "";
    let stripRoot = true;
    let overwrite = true;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = (formData.get("file") || formData.get("files")) as File | null;
      if (!file) {
        return NextResponse.json({ ok: false, error: "ZIP file field 'file' is required" }, { status: 400 });
      }
      targetDir = String(formData.get("targetDir") || "").replace(/^\/+|\/+$/g, "");
      if (formData.get("stripRoot") !== null) {
        stripRoot = formData.get("stripRoot") !== "false";
      }
      if (formData.get("overwrite") !== null) {
        overwrite = formData.get("overwrite") !== "false";
      }
      zipBuffer = Buffer.from(await file.arrayBuffer());
    } else {
      const url = new URL(req.url);
      targetDir = (url.searchParams.get("targetDir") || "").replace(/^\/+|\/+$/g, "");
      if (url.searchParams.get("stripRoot") !== null) {
        stripRoot = url.searchParams.get("stripRoot") !== "false";
      }
      if (url.searchParams.get("overwrite") !== null) {
        overwrite = url.searchParams.get("overwrite") !== "false";
      }
      zipBuffer = Buffer.from(await req.arrayBuffer());
    }

    if (zipBuffer.length === 0) {
      return NextResponse.json({ ok: false, error: "Empty ZIP payload" }, { status: 400 });
    }

    const rawEntries = extractZipBuffer(zipBuffer);
    const normalized = normalizeExtractedZipEntries(rawEntries, { stripSingleRoot: stripRoot });
    if (normalized.length === 0) {
      return NextResponse.json({ ok: false, error: "ZIP archive contains no valid files" }, { status: 400 });
    }

    const filesToWrite: Array<{ relPath: string; absPath: string; data: Buffer }> = [];
    for (const entry of normalized) {
      const relPath = targetDir ? `${targetDir}/${entry.path}` : entry.path;
      const absPath = resolveSafeProjectPath(project, relPath);
      if (!overwrite && fs.existsSync(absPath)) continue;
      filesToWrite.push({ relPath, absPath, data: entry.data });
    }

    if (filesToWrite.length > 0) {
      await commitPullAndPush(
        `feat: import ${filesToWrite.length} file(s) from zip into ${project}`,
        () => {
          for (const item of filesToWrite) {
            writeLocalFileBuffer(item.absPath, item.data);
            const compilePath = path.join("/tmp/oo-compile", project, item.relPath);
            try {
              fs.mkdirSync(path.dirname(compilePath), { recursive: true });
              fs.writeFileSync(compilePath, item.data);
            } catch {}
          }
        }
      );
    }

    return NextResponse.json({
      ok: true,
      project,
      importedCount: filesToWrite.length,
      files: filesToWrite.map((f) => f.relPath),
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
}
