import * as fs from "fs";
import * as path from "path";

export interface ProjectSearchMatch {
  file: string;
  line: number;
  text: string;
}

const SEARCHABLE_EXTENSIONS = new Set([
  ".tex", ".bib", ".cls", ".sty", ".md", ".txt", ".mmd", ".mermaid", ".json", ".yaml", ".yml",
]);

/**
 * Searches all text/TeX/Mermaid files inside a project directory.
 */
export function searchInProjectDir(params: {
  projectDir: string;
  query: string;
  isRegex?: boolean;
  caseSensitive?: boolean;
  maxMatches?: number;
}): { matches: ProjectSearchMatch[]; totalMatches: number; truncated: boolean } {
  const { projectDir, query, isRegex = false, caseSensitive = false, maxMatches = 300 } = params;
  if (!query) {
    return { matches: [], totalMatches: 0, truncated: false };
  }

  let pattern: RegExp;
  try {
    pattern = isRegex
      ? new RegExp(query, caseSensitive ? "g" : "gi")
      : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "g" : "gi");
  } catch (err: any) {
    throw new Error(`Invalid search pattern: ${err.message}`);
  }

  const matches: ProjectSearchMatch[] = [];
  let totalMatches = 0;

  const walk = (dir: string, relBase: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SEARCHABLE_EXTENSIONS.has(ext)) continue;
        try {
          const lines = fs.readFileSync(fullPath, "utf-8").split("\n");
          for (let i = 0; i < lines.length; i++) {
            pattern.lastIndex = 0;
            if (pattern.test(lines[i])) {
              totalMatches++;
              if (matches.length < maxMatches) {
                matches.push({ file: relPath, line: i + 1, text: lines[i].trim() });
              }
            }
          }
        } catch {}
      }
    }
  };

  walk(projectDir, "");
  return {
    matches,
    totalMatches,
    truncated: totalMatches > maxMatches,
  };
}
