import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { findBinaryPath } from "@/lib/latex-engine";
import { countLatexWordsFallback, parseTexcountOutput } from "@/lib/texcount";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execFileAsync = promisify(execFile);

/**
 * POST /api/projects/[name]/wordcount
 * Computes word counts for the project's root/main .tex file using texcount (with LaTeX-aware fallback).
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  const { name: project } = await ctx.params;
  const authResult = requireSession(req as unknown as Request);
  if ("error" in authResult) return authResult.error;

  const body = await req.json().catch(() => ({}));
  const repoRoot = getRepoRoot();
  const settings = readProjectSettings(project, repoRoot);
  const mainFile: string =
    body.mainFile ||
    (settings?.compileTarget === "root" && settings?.rootFile ? settings.rootFile : settings?.mainFile) ||
    "main.tex";

  let mainPath: string;
  try {
    mainPath = resolveSafeProjectPath(project, mainFile);
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }

  if (!fs.existsSync(mainPath)) {
    return NextResponse.json({ ok: false, error: `File not found: ${mainFile}` }, { status: 404 });
  }

  const texcountBin = await findBinaryPath("texcount");
  if (texcountBin) {
    try {
      const detailRes = await execFileAsync(
        texcountBin,
        ["-inc", "-sum", "-brief", path.basename(mainPath)],
        { cwd: path.dirname(mainPath), timeout: 15000 }
      );
      const sumRes = await execFileAsync(
        texcountBin,
        ["-inc", "-sum", "-1", path.basename(mainPath)],
        { cwd: path.dirname(mainPath), timeout: 15000 }
      ).catch(() => ({ stdout: "" }));

      const parsed = parseTexcountOutput(detailRes.stdout, sumRes.stdout);

      return NextResponse.json({
        ok: true,
        method: "texcount",
        mainFile,
        ...parsed,
        detail: detailRes.stdout.trim(),
      });
    } catch {
      // Fall through to built-in counter
    }
  }

  const content = fs.readFileSync(mainPath, "utf-8");
  const counts = countLatexWordsFallback(content);
  return NextResponse.json({
    ok: true,
    method: "builtin",
    mainFile,
    ...counts,
  });
}
