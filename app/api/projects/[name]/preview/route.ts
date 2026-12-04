import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveSafeProjectPath } from "@/lib/git";
import { isCompiledPdfStale } from "@/lib/pdf-cache";
import { findBinaryPath } from "@/lib/latex-engine";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execFileAsync = promisify(execFile);

/**
 * GET /api/projects/[name]/preview?mainFile=main.tex&page=1&dpi=150&format=png
 * Renders a compiled PDF page as an image (auto-compiling if missing or stale).
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  const url = new URL(req.url);
  const mainFile = url.searchParams.get("mainFile") || "main.tex";
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const dpi = Math.min(300, Math.max(72, parseInt(url.searchParams.get("dpi") || "150", 10) || 150));
  const format = url.searchParams.get("format") === "jpeg" ? "jpeg" : "png";

  let projectDir: string;
  try {
    projectDir = resolveSafeProjectPath(project, "");
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }

  const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
  const pdfPath = path.join("/tmp/oo-compile", project, pdfName);
  const staleCheck = isCompiledPdfStale(projectDir, pdfPath);

  if (staleCheck.stale) {
    const internalUrl = `http://127.0.0.1:${process.env.PORT || "8080"}/api/projects/${encodeURIComponent(project)}/compile`;
    const compileResp = await fetch(internalUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(req.headers.get("authorization") ? { Authorization: req.headers.get("authorization")! } : {}),
        ...(req.headers.get("cookie") ? { Cookie: req.headers.get("cookie")! } : {}),
      },
      body: JSON.stringify({ mainFile }),
    });
    if (!compileResp.ok) {
      const errData = await compileResp.json().catch(() => ({}));
      return NextResponse.json(
        { ok: false, error: errData?.error || "Compilation failed", log: errData?.log },
        { status: 422 }
      );
    }
  }

  if (!fs.existsSync(pdfPath)) {
    return NextResponse.json({ ok: false, error: "PDF not found" }, { status: 404 });
  }

  const pdftoppmBin = (await findBinaryPath("pdftoppm")) || "pdftoppm";
  const outDir = path.join("/tmp/oo-preview", project, `http_${Date.now()}`);
  fs.mkdirSync(outDir, { recursive: true });
  const prefix = path.join(outDir, "page");

  try {
    await execFileAsync(pdftoppmBin, [
      format === "jpeg" ? "-jpeg" : "-png",
      "-r",
      String(dpi),
      "-f",
      String(page),
      "-l",
      String(page),
      pdfPath,
      prefix,
    ]);

    const files = fs.readdirSync(outDir).filter((f) => f.startsWith("page-"));
    if (files.length === 0) {
      return NextResponse.json({ ok: false, error: `Page ${page} could not be rendered` }, { status: 404 });
    }
    const imgBuffer = fs.readFileSync(path.join(outDir, files[0]));
    return new NextResponse(new Uint8Array(imgBuffer), {
      headers: {
        "Content-Type": format === "jpeg" ? "image/jpeg" : "image/png",
        "Content-Length": String(imgBuffer.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  } finally {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
  }
}
