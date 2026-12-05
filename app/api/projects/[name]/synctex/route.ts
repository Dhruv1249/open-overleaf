import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { requireSession } from "@/lib/session";
import { getRepoRoot } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { runSynctexForward, runSynctexInverse } from "@/lib/synctex";

function resolveWorkPdf(workDir: string, mainFile: string): string | null {
  const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
  const rootPdf = path.join(workDir, pdfName);
  if (fs.existsSync(rootPdf)) return rootPdf;
  const subPdf = path.join(workDir, path.dirname(mainFile), pdfName);
  if (fs.existsSync(subPdf)) return subPdf;
  return null;
}

/**
 * GET /api/projects/[name]/synctex
 * Forward (mode=forward&file=...&line=...) or inverse (mode=inverse&page=...&x=...&y=...) SyncTeX lookup.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    const url = new URL(req.url);
    const mode = url.searchParams.get("mode") || "forward";
    const settings = readProjectSettings(project, getRepoRoot());
    const mainFile = url.searchParams.get("mainFile") || settings?.mainFile || "main.tex";

    const workDir = `/tmp/oo-compile/${project}`;
    const pdfPath = resolveWorkPdf(workDir, mainFile);
    if (!pdfPath) {
      return NextResponse.json(
        { ok: false, error: "Compiled PDF not found. Compile the project first." },
        { status: 404 }
      );
    }

    if (mode === "inverse") {
      const page = parseInt(url.searchParams.get("page") || "1", 10);
      const x = parseFloat(url.searchParams.get("x") || "0");
      const y = parseFloat(url.searchParams.get("y") || "0");
      if (!Number.isFinite(page) || page < 1) {
        return NextResponse.json({ ok: false, error: "Invalid page parameter" }, { status: 400 });
      }
      const res = await runSynctexInverse({ workDir, pdfPath, page, x, y });
      return NextResponse.json(res, { status: res.ok ? 200 : 404 });
    }

    const file = url.searchParams.get("file") || mainFile;
    const line = parseInt(url.searchParams.get("line") || "1", 10);
    const column = parseInt(url.searchParams.get("column") || "1", 10);
    if (!Number.isFinite(line) || line < 1) {
      return NextResponse.json({ ok: false, error: "Invalid line parameter" }, { status: 400 });
    }

    const res = await runSynctexForward({ workDir, pdfPath, texFile: file, line, column });
    return NextResponse.json(res, { status: res.ok ? 200 : 404 });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
