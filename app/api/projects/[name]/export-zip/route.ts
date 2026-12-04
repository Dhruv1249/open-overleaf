import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { buildProjectZipBuffer } from "@/lib/zip";
import fs from "fs";
import path from "path";

function findCompiledPdf(project: string, mainFile: string): string | null {
  const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
  const candidates = [
    path.join("/tmp/oo-compile", project, pdfName),
    path.join("/tmp/oo-compile", project, path.dirname(mainFile), pdfName),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

/**
 * GET /api/projects/[name]/export-zip?includePdf=1&subPath=...&includeArtifacts=0
 * Downloads the project (or a subfolder) as a .zip archive.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  const url = new URL(req.url);
  const includePdf = url.searchParams.get("includePdf") === "1" || url.searchParams.get("includePdf") === "true";
  const includeArtifacts = url.searchParams.get("includeArtifacts") === "1";
  const subPath = url.searchParams.get("subPath") || undefined;

  try {
    const projectDir = resolveSafeProjectPath(project, "");
    if (!fs.existsSync(projectDir)) {
      return NextResponse.json({ ok: false, error: `Project "${project}" not found` }, { status: 404 });
    }

    const settings = readProjectSettings(project, getRepoRoot());
    const mainFile = url.searchParams.get("mainFile") || settings?.mainFile || "main.tex";
    const compiledPdfPath = includePdf ? findCompiledPdf(project, mainFile) : null;

    const { buffer } = buildProjectZipBuffer({
      projectDir,
      projectName: project,
      subPath,
      includePdf,
      includeArtifacts,
      compiledPdfPath,
    });

    const baseFilename = subPath
      ? `${project}-${path.basename(subPath)}.zip`
      : `${project}.zip`;
    const safeFilename = baseFilename.replace(/[^a-zA-Z0-9._\-]/g, "_");

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(buffer.length),
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
}

/**
 * POST /api/projects/[name]/export-zip
 * Downloads a selected subset of files/folders as a .zip archive.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  try {
    const body = await req.json().catch(() => ({}));
    const paths: string[] = Array.isArray(body?.paths) ? body.paths : [];
    const includePdf = Boolean(body?.includePdf);
    const projectDir = resolveSafeProjectPath(project, "");
    if (!fs.existsSync(projectDir)) {
      return NextResponse.json({ ok: false, error: `Project "${project}" not found` }, { status: 404 });
    }

    const settings = readProjectSettings(project, getRepoRoot());
    const compiledPdfPath = includePdf
      ? findCompiledPdf(project, body?.mainFile || settings?.mainFile || "main.tex")
      : null;

    const { buffer } = buildProjectZipBuffer({
      projectDir,
      projectName: project,
      selectedPaths: paths.length > 0 ? paths : undefined,
      includePdf,
      compiledPdfPath,
    });

    const safeFilename = `${project}-selection.zip`.replace(/[^a-zA-Z0-9._\-]/g, "_");
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(buffer.length),
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
}
