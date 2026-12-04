import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveSafeProjectPath } from "@/lib/git";
import { isCompiledPdfStale } from "@/lib/pdf-cache";
import fs from "fs";
import path from "path";

/**
 * GET /api/projects/[name]/pdf?mainFile=main.tex&download=1&autoCompile=1
 * Serves the compiled PDF from /tmp/oo-compile/[project]/ with staleness headers.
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
  const download = url.searchParams.get("download") === "1";
  const autoCompile = url.searchParams.get("autoCompile") === "1";

  let projectDir = "";
  try {
    projectDir = resolveSafeProjectPath(project, "");
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }

  const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
  const candidatePaths = [
    path.join("/tmp/oo-compile", project, pdfName),
    path.join("/tmp/oo-compile", project, path.dirname(mainFile), pdfName),
    path.join(projectDir, path.dirname(mainFile), pdfName),
    path.join(projectDir, pdfName),
  ];

  const findPdf = () => candidatePaths.find((candidate) => fs.existsSync(candidate)) || "";
  let pdfPath = findPdf();
  let staleInfo = pdfPath ? isCompiledPdfStale(projectDir, pdfPath) : { stale: true, reason: "PDF not found" };

  if (autoCompile && (!pdfPath || staleInfo.stale)) {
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
    if (compileResp.ok) {
      pdfPath = findPdf();
      staleInfo = pdfPath ? isCompiledPdfStale(projectDir, pdfPath) : staleInfo;
    }
  }

  if (!pdfPath) {
    return NextResponse.json(
      { ok: false, error: "PDF not found. Compile first." },
      { status: 404 }
    );
  }

  const data = fs.readFileSync(pdfPath);
  const disposition = download
    ? `attachment; filename="${pdfName}"`
    : `inline; filename="${pdfName}"`;

  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type":        "application/pdf",
      "Content-Length":      String(data.length),
      "Content-Disposition": disposition,
      "X-PDF-Stale":         staleInfo.stale ? "true" : "false",
      "Cache-Control":       "no-cache, no-store, must-revalidate",
      "Pragma":              "no-cache",
    },
  });
}
