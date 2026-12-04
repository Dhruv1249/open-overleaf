import * as fs from "fs";
import * as path from "path";

const IGNORED_ARTIFACT_EXTS = new Set([
  ".aux", ".toc", ".lof", ".lot", ".out", ".log", ".fls", ".fdb_latexmk",
  ".bcf", ".run.xml", ".bbl", ".blg", ".xdv", ".nav", ".snm", ".vrb",
  ".idx", ".ind", ".ilg", ".glo", ".gls", ".glg", ".pdf",
]);

export interface PdfStaleCheckResult {
  stale: boolean;
  reason?: string;
  pdfMtimeMs?: number;
  newestSourceMtimeMs?: number;
  newestSourceFile?: string;
}

/**
 * Checks whether a compiled PDF is missing or older than any source file in the project directory.
 */
export function isCompiledPdfStale(projectDir: string, pdfPath: string): PdfStaleCheckResult {
  if (!fs.existsSync(pdfPath)) {
    return { stale: true, reason: "Compiled PDF does not exist" };
  }

  let pdfMtimeMs = 0;
  try {
    pdfMtimeMs = fs.statSync(pdfPath).mtimeMs;
  } catch {
    return { stale: true, reason: "Unable to stat compiled PDF" };
  }

  if (!fs.existsSync(projectDir)) {
    return { stale: false, pdfMtimeMs };
  }

  let newestMtime = 0;
  let newestFile = "";

  const scanDir = (curDir: string, relBase: string) => {
    for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".next" || entry.name === ".DS_Store") continue;
      const fullPath = path.join(curDir, entry.name);
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        scanDir(fullPath, relPath);
      } else {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".synctex.gz") || IGNORED_ARTIFACT_EXTS.has(path.extname(lower))) {
          continue;
        }
        try {
          const stat = fs.statSync(fullPath);
          if (stat.mtimeMs > newestMtime) {
            newestMtime = stat.mtimeMs;
            newestFile = relPath;
          }
        } catch {}
      }
    }
  };

  scanDir(projectDir, "");

  if (newestMtime > pdfMtimeMs) {
    return {
      stale: true,
      reason: `Source file '${newestFile}' modified after last compile`,
      pdfMtimeMs,
      newestSourceMtimeMs: newestMtime,
      newestSourceFile: newestFile,
    };
  }

  return {
    stale: false,
    pdfMtimeMs,
    newestSourceMtimeMs: newestMtime,
    newestSourceFile: newestFile || undefined,
  };
}
