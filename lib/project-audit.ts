import * as fs from "fs";
import * as path from "path";
import { extractBibKeys } from "./bibtex-helper.ts";
import { parseLatexDiagnostics } from "./latex-diagnostics.ts";

export interface ProjectAuditReport {
  projectName: string;
  mainFile: string;
  ok: boolean;
  summary: string;
  missingAssets: Array<{ file: string; line: number; target: string; kind: "image" | "input" | "bib" }>;
  undefinedCitations: string[];
  undefinedReferences: string[];
  unusedBibKeys: string[];
  definedLabelsCount: number;
  definedBibKeysCount: number;
  overfullBoxCount: number;
  compileErrorCount: number;
  compileWarningCount: number;
}

const IMAGE_PROBE_EXTS = ["", ".pdf", ".png", ".jpg", ".jpeg", ".eps", ".svg"];
const TEX_PROBE_EXTS = ["", ".tex"];

function stripLatexComments(content: string): string {
  return content.replace(/(^|[^\\])%.*$/gm, "$1");
}

function resolveWithExts(baseDirs: string[], refPath: string, exts: string[]): boolean {
  for (const base of baseDirs) {
    for (const ext of exts) {
      const candidate = path.resolve(base, `${refPath}${ext}`);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Performs a pre-flight static and build-log audit of a LaTeX project.
 */
export function auditLatexProject(params: {
  projectDir: string;
  projectName: string;
  mainFile?: string;
  compileDir?: string;
}): ProjectAuditReport {
  const { projectDir, projectName, mainFile = "main.tex", compileDir } = params;

  const texFiles: string[] = [];
  const bibFiles: string[] = [];

  const walk = (dir: string, relBase: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.toLowerCase().endsWith(".tex")) {
        texFiles.push(rel);
      } else if (entry.name.toLowerCase().endsWith(".bib")) {
        bibFiles.push(rel);
      }
    }
  };
  walk(projectDir, "");

  const definedBibKeys = new Set<string>();
  for (const bibRel of bibFiles) {
    try {
      const content = fs.readFileSync(path.join(projectDir, bibRel), "utf-8");
      for (const k of extractBibKeys(content)) {
        definedBibKeys.add(k);
      }
    } catch {}
  }

  const definedLabels = new Set<string>();
  const referencedLabels = new Set<string>();
  const citedKeys = new Set<string>();
  const missingAssets: ProjectAuditReport["missingAssets"] = [];

  const graphicsPaths: string[] = [projectDir];

  // Collect \graphicspath directives first
  for (const texRel of texFiles) {
    try {
      const raw = stripLatexComments(fs.readFileSync(path.join(projectDir, texRel), "utf-8"));
      const gpMatches = raw.matchAll(/\\graphicspath\s*\{([\s\S]*?)\}/g);
      for (const gm of gpMatches) {
        for (const sub of gm[1].matchAll(/\{([^}]+)\}/g)) {
          graphicsPaths.push(path.resolve(projectDir, sub[1]));
        }
      }
    } catch {}
  }

  for (const texRel of texFiles) {
    const absTex = path.join(projectDir, texRel);
    const texDir = path.dirname(absTex);
    const raw = fs.readFileSync(absTex, "utf-8");
    const lines = raw.split("\n");

    lines.forEach((lineText, idx) => {
      const cleanLine = stripLatexComments(lineText);
      const lineNum = idx + 1;

      // \label{...}
      for (const m of cleanLine.matchAll(/\\label\s*\{([^}]+)\}/g)) {
        definedLabels.add(m[1].trim());
      }

      // \ref, \eqref, \autoref, \cref, \pageref
      for (const m of cleanLine.matchAll(/\\(?:eq|auto|page|c|C)?ref\*?\s*\{([^}]+)\}/g)) {
        for (const k of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
          referencedLabels.add(k);
        }
      }

      // \cite, \citep, \citet, \autocite, \parencite, \textcite
      for (const m of cleanLine.matchAll(/\\(?:auto|paren|text|super|foot|full)?cite[tp]?\*?(?:\[[^\]]*\])*\s*\{([^}]+)\}/g)) {
        for (const k of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
          citedKeys.add(k);
        }
      }

      // \includegraphics[...]{path}
      for (const m of cleanLine.matchAll(/\\includegraphics(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
        const target = m[1].trim();
        if (!target || target.includes("#")) continue;
        if (!resolveWithExts([texDir, projectDir, ...graphicsPaths], target, IMAGE_PROBE_EXTS)) {
          missingAssets.push({ file: texRel, line: lineNum, target, kind: "image" });
        }
      }

      // \input / \include / \subfile
      for (const m of cleanLine.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
        const target = m[1].trim();
        if (!target || target.includes("#")) continue;
        if (!resolveWithExts([texDir, projectDir], target, TEX_PROBE_EXTS)) {
          missingAssets.push({ file: texRel, line: lineNum, target, kind: "input" });
        }
      }

      // \bibliography{a,b} / \addbibresource{a.bib}
      for (const m of cleanLine.matchAll(/\\(?:bibliography|addbibresource)\s*\{([^}]+)\}/g)) {
        for (const target of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
          if (!resolveWithExts([texDir, projectDir], target, ["", ".bib"])) {
            missingAssets.push({ file: texRel, line: lineNum, target, kind: "bib" });
          }
        }
      }
    });
  }

  const undefinedCitations = Array.from(citedKeys).filter((k) => !definedBibKeys.has(k));
  const undefinedReferences = Array.from(referencedLabels).filter((k) => !definedLabels.has(k));
  const unusedBibKeys = Array.from(definedBibKeys).filter((k) => !citedKeys.has(k));

  let overfullBoxCount = 0;
  let compileErrorCount = 0;
  let compileWarningCount = 0;

  if (compileDir && fs.existsSync(compileDir)) {
    const logCandidate = [
      path.join(compileDir, "compile.log"),
      path.join(compileDir, path.basename(mainFile).replace(/\.tex$/i, ".log")),
    ].find((p) => fs.existsSync(p));
    if (logCandidate) {
      const parsed = parseLatexDiagnostics(fs.readFileSync(logCandidate, "utf-8"), 200);
      compileErrorCount = parsed.totalErrors;
      compileWarningCount = parsed.totalWarnings;
      overfullBoxCount = parsed.warnings.filter((w) => w.type?.includes("Overfull")).length;
    }
  }

  const ok =
    missingAssets.length === 0 &&
    undefinedCitations.length === 0 &&
    undefinedReferences.length === 0 &&
    compileErrorCount === 0;

  const summary = ok
    ? `Audit passed: 0 missing assets, 0 undefined citations/refs (${unusedBibKeys.length} unused bib keys, ${overfullBoxCount} overfull boxes)`
    : `Audit found ${missingAssets.length} missing asset(s), ${undefinedCitations.length} undefined citation(s), ${undefinedReferences.length} undefined ref(s), ${compileErrorCount} compile error(s)`;

  return {
    projectName,
    mainFile,
    ok,
    summary,
    missingAssets,
    undefinedCitations,
    undefinedReferences,
    unusedBibKeys,
    definedLabelsCount: definedLabels.size,
    definedBibKeysCount: definedBibKeys.size,
    overfullBoxCount,
    compileErrorCount,
    compileWarningCount,
  };
}
