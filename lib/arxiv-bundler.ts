import * as fs from "fs";
import * as path from "path";
import { createZipBuffer } from "./zip.ts";

export interface ArxivBundleOptions {
  projectDir: string;
  projectName: string;
  mainFile?: string;
  compileDir?: string;
  stripComments?: boolean;
}

export interface ArxivBundleResult {
  buffer: Buffer;
  filename: string;
  includedFiles: string[];
  skippedFiles: string[];
  hasBbl: boolean;
}

/**
 * Strips LaTeX comments (`% ...`) outside escaped `\%` while preserving magic `%!TeX` lines.
 */
export function stripLatexCommentsPreserveMagic(texSource: string): string {
  return texSource
    .split("\n")
    .map((line) => {
      if (/^\s*%\s*!tex/i.test(line)) return line;
      if (/^\s*%/.test(line)) return "";
      return line.replace(/([^\\])%.*$/, "$1");
    })
    .join("\n");
}

const SKIP_EXTENSIONS = new Set([
  ".aux", ".log", ".out", ".fls", ".fdb_latexmk", ".synctex.gz", ".xdv",
  ".nav", ".snm", ".vrb", ".toc", ".lof", ".lot", ".bcf", ".run.xml",
  ".blg", ".mmd", ".mermaid", ".bib", ".pdf", ".zip",
]);

const INCLUDE_SUPPORT_EXTS = new Set([".cls", ".sty", ".bst", ".bbx", ".cbx", ".lbx", ".def", ".cfg", ".fd", ".bbl"]);
const GRAPHIC_PROBE_EXTS = ["", ".pdf", ".png", ".jpg", ".jpeg", ".eps"];

/**
 * Packages a clean arXiv / camera-ready `.zip` bundle containing `.tex` sources,
 * compiled `.bbl` (so arXiv builds without BibTeX), class/style files, and referenced figures.
 */
export function buildArxivSubmissionBundle(options: ArxivBundleOptions): ArxivBundleResult {
  const {
    projectDir,
    projectName,
    mainFile = "main.tex",
    compileDir,
    stripComments = false,
  } = options;

  const normalizedMain = mainFile.replace(/^\/+/, "");
  const mainAbs = path.resolve(projectDir, normalizedMain);
  if (!fs.existsSync(mainAbs)) {
    throw new Error(`Main TeX file "${normalizedMain}" not found in "${projectName}"`);
  }

  const zipEntries: Array<{ path: string; data: Buffer }> = [];
  const includedSet = new Set<string>();
  const skippedFiles: string[] = [];

  const addFileEntry = (relPath: string, data: Buffer) => {
    const cleanRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (includedSet.has(cleanRel)) return;
    includedSet.add(cleanRel);
    zipEntries.push({ path: cleanRel, data });
  };

  // Collect all .tex files and support files + scan graphics references
  const referencedGraphics = new Set<string>();
  const graphicsSearchDirs: string[] = [projectDir];

  const walkProject = (dir: string, relBase: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walkProject(full, rel);
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if (ext === ".tex") {
        let content = fs.readFileSync(full, "utf-8");
        for (const gp of content.matchAll(/\\graphicspath\s*\{([\s\S]*?)\}/g)) {
          for (const sub of gp[1].matchAll(/\{([^}]+)\}/g)) {
            graphicsSearchDirs.push(path.resolve(projectDir, sub[1]));
          }
        }
        for (const ig of content.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
          referencedGraphics.add(ig[1].trim());
        }
        if (stripComments) {
          content = stripLatexCommentsPreserveMagic(content);
        }
        addFileEntry(rel, Buffer.from(content, "utf-8"));
      } else if (INCLUDE_SUPPORT_EXTS.has(ext)) {
        addFileEntry(rel, fs.readFileSync(full));
      } else if (SKIP_EXTENSIONS.has(ext)) {
        skippedFiles.push(rel);
      }
    }
  };

  walkProject(projectDir, "");

  // Resolve and bundle only referenced figures (even if stored as .pdf or raster images)
  for (const figRef of referencedGraphics) {
    for (const baseDir of graphicsSearchDirs) {
      let matched = false;
      for (const ext of GRAPHIC_PROBE_EXTS) {
        const candAbs = path.resolve(baseDir, `${figRef}${ext}`);
        if (
          candAbs.startsWith(path.resolve(projectDir) + path.sep) &&
          fs.existsSync(candAbs) &&
          fs.statSync(candAbs).isFile()
        ) {
          const relFromProj = path.relative(projectDir, candAbs);
          addFileEntry(relFromProj, fs.readFileSync(candAbs));
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
  }

  // Locate compiled .bbl matching mainFile in compile cache or project dir
  const bblName = path.basename(normalizedMain).replace(/\.tex$/i, ".bbl");
  const mainDirRel = path.dirname(normalizedMain) === "." ? "" : path.dirname(normalizedMain);
  const targetBblRel = mainDirRel ? `${mainDirRel}/${bblName}` : bblName;
  let hasBbl = includedSet.has(targetBblRel);

  if (!hasBbl && compileDir) {
    for (const cand of [
      path.join(compileDir, targetBblRel),
      path.join(compileDir, bblName),
    ]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        addFileEntry(targetBblRel, fs.readFileSync(cand));
        hasBbl = true;
        break;
      }
    }
  }

  const buffer = createZipBuffer(zipEntries);
  const safeName = `${projectName}-arxiv-submission.zip`.replace(/[^a-zA-Z0-9._\-]/g, "_");

  return {
    buffer,
    filename: safeName,
    includedFiles: Array.from(includedSet).sort(),
    skippedFiles: skippedFiles.sort(),
    hasBbl,
  };
}
