import * as fs from "fs";
import * as path from "path";

export interface IndexedLabel {
  name: string;
  file: string;
  line: number;
  context: string;
}

export interface IndexedCitation {
  key: string;
  entryType: string;
  title: string;
  author: string;
  year: string;
  file: string;
}

export interface IndexedCommand {
  name: string;
  argCount: number;
  isEnv: boolean;
  file: string;
}

export interface ProjectSymbolsIndex {
  labels: IndexedLabel[];
  citations: IndexedCitation[];
  commands: IndexedCommand[];
  texFiles: string[];
  bibFiles: string[];
  imageFiles: string[];
  allFiles: string[];
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".eps", ".pdf"]);

function extractBibField(block: string, fieldName: string): string {
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*(?:\\{([\\s\\S]*?)\\}|"([^"]*)"|([0-9]{4}))`, "i");
  const m = block.match(re);
  if (!m) return "";
  return (m[1] || m[2] || m[3] || "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Parses BibTeX entries from a `.bib` file string into structured citation suggestions.
 */
export function parseBibEntries(bibContent: string, file: string): IndexedCitation[] {
  const results: IndexedCitation[] = [];
  const headerRe = /@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,/g;
  const headers: Array<{ entryType: string; key: string; start: number }> = [];
  let match: RegExpExecArray | null;

  while ((match = headerRe.exec(bibContent)) !== null) {
    const entryType = match[1].toLowerCase();
    if (entryType === "string" || entryType === "preamble" || entryType === "comment") continue;
    headers.push({ entryType, key: match[2].trim(), start: match.index });
  }

  for (let i = 0; i < headers.length; i++) {
    const end = i + 1 < headers.length ? headers[i + 1].start : bibContent.length;
    const block = bibContent.slice(headers[i].start, end);
    results.push({
      key: headers[i].key,
      entryType: headers[i].entryType,
      title: extractBibField(block, "title"),
      author: extractBibField(block, "author"),
      year: extractBibField(block, "year"),
      file,
    });
  }

  return results;
}

/**
 * Scans a project directory for cross-file labels, BibTeX entries, custom commands/environments, and asset paths.
 */
export function indexProjectSymbols(projectDir: string): ProjectSymbolsIndex {
  const labels: IndexedLabel[] = [];
  const citations: IndexedCitation[] = [];
  const commands: IndexedCommand[] = [];
  const texFiles: string[] = [];
  const bibFiles: string[] = [];
  const imageFiles: string[] = [];
  const allFiles: string[] = [];

  const seenLabels = new Set<string>();
  const seenKeys = new Set<string>();
  const seenCmds = new Set<string>();

  const walk = (dir: string, relBase: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if ([".aux", ".log", ".out", ".fls", ".fdb_latexmk", ".synctex.gz", ".xdv"].includes(ext)) {
        continue;
      }
      allFiles.push(rel);

      if (ext === ".tex") texFiles.push(rel);
      if (ext === ".bib") bibFiles.push(rel);
      if (IMAGE_EXTS.has(ext)) imageFiles.push(rel);

      if (ext === ".tex" || ext === ".sty" || ext === ".cls") {
        try {
          const content = fs.readFileSync(full, "utf-8");
          const lines = content.split("\n");
          let lastHeading = "";

          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.trim().startsWith("%")) continue;

            const sec = line.match(/\\(?:section|subsection|subsubsection|chapter|caption)\*?\{([^}]+)\}/);
            if (sec) lastHeading = sec[1].trim();

            for (const lm of line.matchAll(/\\label\{([^}]+)\}/g)) {
              const name = lm[1].trim();
              if (!seenLabels.has(name)) {
                seenLabels.add(name);
                labels.push({
                  name,
                  file: rel,
                  line: i + 1,
                  context: lastHeading || line.trim().slice(0, 80),
                });
              }
            }

            const cmdMatch = line.match(/\\(?:newcommand|renewcommand|providecommand)\*?\{\\([a-zA-Z@]+)\}(?:\[(\d)\])?/);
            if (cmdMatch && !seenCmds.has(`cmd:${cmdMatch[1]}`)) {
              seenCmds.add(`cmd:${cmdMatch[1]}`);
              commands.push({
                name: cmdMatch[1],
                argCount: cmdMatch[2] ? parseInt(cmdMatch[2], 10) : 0,
                isEnv: false,
                file: rel,
              });
            }

            const mathOpMatch = line.match(/\\DeclareMathOperator\*?\{\\([a-zA-Z@]+)\}/);
            if (mathOpMatch && !seenCmds.has(`cmd:${mathOpMatch[1]}`)) {
              seenCmds.add(`cmd:${mathOpMatch[1]}`);
              commands.push({
                name: mathOpMatch[1],
                argCount: 0,
                isEnv: false,
                file: rel,
              });
            }

            const envMatch = line.match(/\\(?:newenvironment|newtheorem)\*?\{([a-zA-Z*]+)\}(?:\[(\d)\])?/);
            if (envMatch && !seenCmds.has(`env:${envMatch[1]}`)) {
              seenCmds.add(`env:${envMatch[1]}`);
              commands.push({
                name: envMatch[1],
                argCount: envMatch[2] ? parseInt(envMatch[2], 10) : 0,
                isEnv: true,
                file: rel,
              });
            }
          }
        } catch {}
      } else if (ext === ".bib") {
        try {
          const content = fs.readFileSync(full, "utf-8");
          for (const c of parseBibEntries(content, rel)) {
            if (!seenKeys.has(c.key)) {
              seenKeys.add(c.key);
              citations.push(c);
            }
          }
        } catch {}
      }
    }
  };

  walk(projectDir, "");

  return {
    labels,
    citations,
    commands,
    texFiles: texFiles.sort(),
    bibFiles: bibFiles.sort(),
    imageFiles: imageFiles.sort(),
    allFiles: allFiles.sort(),
  };
}
