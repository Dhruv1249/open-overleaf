import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getRepoRoot, resolveSafeProjectPath } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { findBinaryPath } from "@/lib/latex-engine";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execFileAsync = promisify(execFile);

/**
 * Fallback LaTeX-aware word counter when texcount is not installed.
 */
function countLatexWordsFallback(texSource: string): {
  wordsInText: number;
  wordsInHeaders: number;
  wordsInCaptions: number;
  totalWords: number;
} {
  const withoutComments = texSource.replace(/(^|[^\\])%.*$/gm, "$1");
  const bodyMatch = withoutComments.match(/\\begin\{document\}([\s\S]*?)\\end\{document\}/);
  const body = bodyMatch ? bodyMatch[1] : withoutComments;

  const headerMatches = Array.from(body.matchAll(/\\(?:part|chapter|section|subsection|subsubsection)\*?\{([^}]*)\}/g));
  const captionMatches = Array.from(body.matchAll(/\\caption\*?(?:\[[^\]]*\])?\{([^}]*)\}/g));

  const countWords = (text: string) =>
    text
      .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, " ")
      .replace(/[{}~\\$&%#_^]/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => /[a-zA-Z0-9]/.test(w)).length;

  const wordsInHeaders = headerMatches.reduce((acc, m) => acc + countWords(m[1]), 0);
  const wordsInCaptions = captionMatches.reduce((acc, m) => acc + countWords(m[1]), 0);
  const totalBodyWords = countWords(
    body
      .replace(/\\begin\{(?:equation|align|gather|thebibliography)\*?\}[\s\S]*?\\end\{(?:equation|align|gather|thebibliography)\*?\}/g, " ")
  );
  const wordsInText = Math.max(0, totalBodyWords - wordsInHeaders - wordsInCaptions);

  return {
    wordsInText,
    wordsInHeaders,
    wordsInCaptions,
    totalWords: wordsInText + wordsInHeaders + wordsInCaptions,
  };
}

/**
 * POST /api/projects/[name]/wordcount
 * Computes word counts for the project's main .tex file using texcount (with LaTeX-aware fallback).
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
  const mainFile: string = body.mainFile || settings?.mainFile || "main.tex";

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
      const { stdout } = await execFileAsync(
        texcountBin,
        ["-inc", "-sum", "-1", path.basename(mainPath)],
        { cwd: path.dirname(mainPath), timeout: 15000 }
      );
      const total = parseInt(stdout.trim().split(/\s+/).pop() || "0", 10);
      const detailRes = await execFileAsync(
        texcountBin,
        ["-inc", "-brief", path.basename(mainPath)],
        { cwd: path.dirname(mainPath), timeout: 15000 }
      ).catch(() => ({ stdout: "" }));

      return NextResponse.json({
        ok: true,
        method: "texcount",
        mainFile,
        totalWords: Number.isFinite(total) ? total : 0,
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
