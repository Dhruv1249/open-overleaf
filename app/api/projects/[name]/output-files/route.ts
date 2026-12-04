import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveSafeProjectPath } from "@/lib/git";
import fs from "fs";
import path from "path";

const OUTPUT_ARTIFACT_EXTENSIONS = new Set([
  ".log", ".aux", ".bbl", ".blg", ".bcf", ".run.xml",
  ".fls", ".fdb_latexmk", ".toc", ".lof", ".lot", ".out",
  ".idx", ".ind", ".ilg", ".glo", ".gls", ".glg",
  ".nav", ".snm", ".vrb", ".xdv", ".pdf",
]);

/**
 * GET /api/projects/[name]/output-files
 * Lists generated TeX output/build files in /tmp/oo-compile/<project>,
 * or downloads a specific file when ?file=<relpath> is passed.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  try {
    resolveSafeProjectPath(project, "");
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }

  const workDir = path.resolve("/tmp/oo-compile", project);
  const url = new URL(req.url);
  const requestedFile = url.searchParams.get("file");

  if (requestedFile) {
    const safeFile = path.resolve(workDir, requestedFile);
    if (!safeFile.startsWith(workDir + path.sep) || !fs.existsSync(safeFile) || fs.statSync(safeFile).isDirectory()) {
      return NextResponse.json({ ok: false, error: "Output file not found" }, { status: 404 });
    }
    const data = fs.readFileSync(safeFile);
    const isPdf = requestedFile.toLowerCase().endsWith(".pdf");
    const isText = /\.(log|aux|bbl|blg|fls|fdb_latexmk|toc|out|run\.xml|bcf)$/i.test(requestedFile);
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": isPdf ? "application/pdf" : isText ? "text/plain; charset=utf-8" : "application/octet-stream",
        "Content-Length": String(data.length),
        "Content-Disposition": `attachment; filename="${path.basename(requestedFile)}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  if (!fs.existsSync(workDir)) {
    return NextResponse.json({ ok: true, files: [] });
  }

  const files: Array<{ path: string; name: string; sizeBytes: number; mtimeMs: number }> = [];
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".synctex.gz") || OUTPUT_ARTIFACT_EXTENSIONS.has(path.extname(lower))) {
          const stat = fs.statSync(full);
          files.push({
            path: rel,
            name: entry.name,
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
          });
        }
      }
    }
  };
  walk(workDir, "");
  files.sort((a, b) => a.path.localeCompare(b.path));

  return NextResponse.json({ ok: true, files });
}
