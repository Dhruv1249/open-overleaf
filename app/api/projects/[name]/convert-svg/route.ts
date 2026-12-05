import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { requireSession } from "@/lib/session";
import { commitPullAndPush, resolveSafeProjectPath } from "@/lib/git";
import { findBinaryPath } from "@/lib/latex-engine";

const execFileAsync = promisify(execFile);

/**
 * POST /api/projects/[name]/convert-svg
 * Converts an SVG string (e.g. rendered Mermaid diagram) into a LaTeX-ready PDF or high-DPI PNG asset.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    const svgContent = typeof body.svgContent === "string" ? body.svgContent : "";
    const format: "pdf" | "png" = body.format === "png" ? "png" : "pdf";
    let outputPath = typeof body.outputPath === "string" && body.outputPath.trim()
      ? body.outputPath.trim().replace(/^\/+/, "")
      : `figures/diagram.${format}`;

    if (!svgContent.trim() || !svgContent.includes("<svg")) {
      return NextResponse.json({ ok: false, error: "Valid svgContent is required" }, { status: 400 });
    }

    // Ensure extension matches selected output format
    if (!outputPath.toLowerCase().endsWith(`.${format}`)) {
      outputPath = `${outputPath.replace(/\.(svg|pdf|png|mmd|mermaid)$/i, "")}.${format}`;
    }

    const targetAbsPath = resolveSafeProjectPath(project, outputPath);
    const tmpDir = `/tmp/oo-svg/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpSvg = path.join(tmpDir, "input.svg");
    const tmpOut = path.join(tmpDir, `output.${format}`);

    try {
      fs.writeFileSync(tmpSvg, svgContent, "utf-8");

      const rsvgBin = await findBinaryPath("rsvg-convert");
      const magickBin = (await findBinaryPath("magick")) || (await findBinaryPath("convert"));

      if (rsvgBin) {
        const args = format === "pdf"
          ? ["-f", "pdf", "-o", tmpOut, tmpSvg]
          : ["-f", "png", "-z", "2", "-o", tmpOut, tmpSvg];
        await execFileAsync(rsvgBin, args, { timeout: 20000 });
      } else if (magickBin) {
        const args = format === "pdf"
          ? ["-background", "white", "-density", "300", tmpSvg, tmpOut]
          : ["-background", "white", "-density", "220", tmpSvg, tmpOut];
        await execFileAsync(magickBin, args, { timeout: 20000 });
      } else {
        return NextResponse.json(
          { ok: false, error: "No SVG converter installed on server (requires rsvg-convert or imagemagick)." },
          { status: 503 }
        );
      }

      if (!fs.existsSync(tmpOut)) {
        throw new Error("SVG conversion produced no output file");
      }

      const outBuffer = fs.readFileSync(tmpOut);

      await commitPullAndPush(`feat: export Mermaid figure ${outputPath} in ${project}`, () => {
        fs.mkdirSync(path.dirname(targetAbsPath), { recursive: true });
        fs.writeFileSync(targetAbsPath, outBuffer);
      });

      // Keep incremental compile cache warm if present
      const compileCacheTarget = path.resolve(`/tmp/oo-compile/${project}`, outputPath);
      if (compileCacheTarget.startsWith(path.resolve(`/tmp/oo-compile/${project}`) + path.sep)) {
        try {
          fs.mkdirSync(path.dirname(compileCacheTarget), { recursive: true });
          fs.writeFileSync(compileCacheTarget, outBuffer);
        } catch {}
      }

      const noExt = outputPath.replace(/\.(pdf|png)$/i, "");
      const latexSnippet = `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.9\\linewidth]{${noExt}}\n  \\caption{Diagram}\n  \\label{fig:${path.basename(noExt).replace(/[^a-zA-Z0-9_-]/g, "-")}}\n\\end{figure}`;

      return NextResponse.json({
        ok: true,
        path: outputPath,
        format,
        size: outBuffer.length,
        latexSnippet,
      });
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 500 });
  }
}
