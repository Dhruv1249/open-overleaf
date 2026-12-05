export interface ParsedTexcountOutput {
  wordsInText?: number;
  wordsInHeaders?: number;
  wordsInCaptions?: number;
  totalWords: number;
}

/**
 * Parses `texcount` stdout (supporting both `-brief` breakdowns and `-sum -1` outputs,
 * even when trailing `(errors:N)` lines are present).
 */
export function parseTexcountOutput(briefStdout: string, sumOneLineStdout = ""): ParsedTexcountOutput {
  const breakdownRe = /(\d+)\+(\d+)\+(\d+)\s+\([^)]*\)\s+File(?:\(s\)\s+total)?:/g;
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = breakdownRe.exec(briefStdout)) !== null) {
    lastMatch = m;
  }

  if (lastMatch) {
    const wordsInText = parseInt(lastMatch[1], 10) || 0;
    const wordsInHeaders = parseInt(lastMatch[2], 10) || 0;
    const wordsInCaptions = parseInt(lastMatch[3], 10) || 0;
    return {
      wordsInText,
      wordsInHeaders,
      wordsInCaptions,
      totalWords: wordsInText + wordsInHeaders + wordsInCaptions,
    };
  }

  // Fallback to -sum -1 output: take first standalone numeric token/line (ignoring trailing `(errors:N)`)
  const lineNum = sumOneLineStdout
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^\d+$/.test(l));
  if (lineNum) {
    return { totalWords: parseInt(lineNum, 10) || 0 };
  }

  const firstInt = sumOneLineStdout.replace(/\(errors?:\d+\)/gi, "").match(/\b(\d+)\b/);
  return { totalWords: firstInt ? parseInt(firstInt[1], 10) || 0 : 0 };
}

/**
 * Fallback LaTeX-aware word counter when `texcount` is unavailable.
 */
export function countLatexWordsFallback(texSource: string): {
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
    body.replace(/\\begin\{(?:equation|align|gather|thebibliography)\*?\}[\s\S]*?\\end\{(?:equation|align|gather|thebibliography)\*?\}/g, " ")
  );
  const wordsInText = Math.max(0, totalBodyWords - wordsInHeaders - wordsInCaptions);

  return {
    wordsInText,
    wordsInHeaders,
    wordsInCaptions,
    totalWords: wordsInText + wordsInHeaders + wordsInCaptions,
  };
}
