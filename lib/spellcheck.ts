import * as fs from "fs";
import { spawnSync } from "child_process";

export interface SpellIssue {
  word: string;
  line: number; // 1-indexed
  startColumn: number; // 1-indexed
  endColumn: number; // 1-indexed exclusive
  suggestions: string[];
}

export interface SpellcheckResult {
  ok: boolean;
  engine: "hunspell" | "system-dict" | "unavailable";
  issues: SpellIssue[];
}

const CUSTOM_LATEX_IGNORE = new Set([
  "latex", "tex", "pdflatex", "xelatex", "lualatex", "bibtex", "biblatex",
  "tikz", "pgfplots", "overleaf", "arxiv", "ieee", "llncs", "springer",
  "citet", "citep", "eqref", "autoref", "cref", "toprule", "midrule", "bottomrule",
  "al", "et", "eg", "ie", "viz", "vs", "phd", "mphil", "msc", "bsc",
  "dataset", "datasets", "hyperparameter", "hyperparameters", "ablation",
  "ablations", "pretrain", "pretrained", "finetune", "finetuned", "tokenizer",
  "embeddings", "backpropagation", "convolutional", "transformer", "transformers",
  "autocorrelation", "runtime", "codebase", "backend", "frontend", "api", "apis",
]);

let cachedSystemDict: Set<string> | null = null;
let hunspellDictAvailable: boolean | null = null;

function checkHunspellAvailable(): boolean {
  if (hunspellDictAvailable !== null) return hunspellDictAvailable;
  try {
    const res = spawnSync("hunspell", ["-d", "en_US", "-a"], {
      input: "hello\n",
      encoding: "utf-8",
      timeout: 3000,
    });
    hunspellDictAvailable = res.status === 0 && !String(res.stderr || "").includes("Can't open affix");
  } catch {
    hunspellDictAvailable = false;
  }
  return hunspellDictAvailable;
}

function getSystemDictWords(): Set<string> | null {
  if (cachedSystemDict) return cachedSystemDict;
  for (const cand of ["/usr/share/dict/words", "/usr/share/dict/american-english"]) {
    if (fs.existsSync(cand)) {
      const set = new Set<string>();
      const lines = fs.readFileSync(cand, "utf-8").split("\n");
      for (const w of lines) {
        const clean = w.trim().toLowerCase();
        if (clean) set.add(clean);
      }
      cachedSystemDict = set;
      return set;
    }
  }
  return null;
}

/**
 * Replaces LaTeX commands, comments, URLs, brace arguments (labels/citations/refs), and math spans
 * with same-length spaces so token character offsets stay 100% aligned with original lines.
 */
export function maskLatexNonProse(text: string): string {
  const chars = text.split("");
  const maskSpan = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      if (chars[i] !== "\n") chars[i] = " ";
    }
  };

  let i = 0;
  while (i < chars.length) {
    // Escaped chars like \% or \$
    if (chars[i] === "\\" && i + 1 < chars.length && !/[a-zA-Z]/.test(chars[i + 1])) {
      maskSpan(i, i + 2);
      i += 2;
      continue;
    }

    // Comments % ... EOL
    if (chars[i] === "%") {
      const start = i;
      while (i < chars.length && chars[i] !== "\n") i++;
      maskSpan(start, i);
      continue;
    }

    // $$ ... $$ or $ ... $ math spans
    if (chars[i] === "$") {
      const isDouble = chars[i + 1] === "$";
      const start = i;
      i += isDouble ? 2 : 1;
      while (i < chars.length) {
        if (chars[i] === "\\" && i + 1 < chars.length) {
          i += 2;
          continue;
        }
        if (isDouble && chars[i] === "$" && chars[i + 1] === "$") {
          i += 2;
          break;
        }
        if (!isDouble && (chars[i] === "$" || chars[i] === "\n")) {
          if (chars[i] === "$") i++;
          break;
        }
        i++;
      }
      maskSpan(start, i);
      continue;
    }

    // \[ ... \] or \( ... \)
    if (chars[i] === "\\" && (chars[i + 1] === "[" || chars[i + 1] === "(")) {
      const closeChar = chars[i + 1] === "[" ? "]" : ")";
      const start = i;
      i += 2;
      while (i < chars.length) {
        if (chars[i] === "\\" && chars[i + 1] === closeChar) {
          i += 2;
          break;
        }
        i++;
      }
      maskSpan(start, i);
      continue;
    }

    // Commands whose brace arguments hold identifiers/paths/packages rather than prose
    if (chars[i] === "\\") {
      const rest = text.slice(i);
      const cmdMatch = rest.match(/^\\([a-zA-Z@]+\*?)/);
      if (cmdMatch) {
        const cmdName = cmdMatch[1].replace(/\*$/, "");
        maskSpan(i, i + cmdMatch[0].length);
        i += cmdMatch[0].length;

        const nonProseArgCmds = new Set([
          "cite", "citep", "citet", "parencite", "textcite", "autocite", "nocite",
          "ref", "eqref", "autoref", "cref", "Cref", "pageref", "label",
          "begin", "end", "usepackage", "documentclass", "input", "include", "subfile",
          "includegraphics", "bibliography", "bibliographystyle", "addbibresource",
          "graphicspath", "url", "href", "texttt", "verb", "newcommand", "renewcommand",
          "DeclareMathOperator", "newenvironment", "newtheorem", "vspace", "hspace", "setlength",
        ]);
        if (nonProseArgCmds.has(cmdName)) {
          // Skip optional [...] then mask {...}
          while (i < chars.length && chars[i] === "[") {
            const s = i;
            while (i < chars.length && chars[i] !== "]" && chars[i] !== "\n") i++;
            if (chars[i] === "]") i++;
            maskSpan(s, i);
          }
          if (chars[i] === "{") {
            const s = i;
            let depth = 0;
            while (i < chars.length) {
              if (chars[i] === "{") depth++;
              else if (chars[i] === "}") {
                depth--;
                if (depth === 0) {
                  i++;
                  break;
                }
              } else if (chars[i] === "\n") break;
              i++;
            }
            maskSpan(s, i);
          }
        }
        continue;
      }
    }

    i++;
  }

  return chars.join("");
}

/**
 * Checks LaTeX prose spelling via hunspell (when `en_US` dictionary is installed) or system dictionary.
 */
export function spellcheckLatexText(rawContent: string, maxIssues = 200): SpellcheckResult {
  const masked = maskLatexNonProse(rawContent);
  const lines = masked.split("\n");
  const useHunspell = checkHunspellAvailable();
  const sysDict = !useHunspell ? getSystemDictWords() : null;

  if (!useHunspell && !sysDict) {
    return { ok: true, engine: "unavailable", issues: [] };
  }

  const wordTokens: Array<{ word: string; line: number; startCol: number; endCol: number }> = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const lineStr = lines[idx];
    for (const m of lineStr.matchAll(/\b([A-Za-z][A-Za-z']{1,})\b/g)) {
      const word = m[1].replace(/^'+|'+$/g, "");
      if (word.length < 3 || /^[A-Z0-9]+$/.test(word)) continue; // Ignore short tokens & acronyms
      if (CUSTOM_LATEX_IGNORE.has(word.toLowerCase())) continue;
      if (/[a-z][A-Z]/.test(word)) continue; // Ignore camelCase identifiers
      const col = (m.index ?? 0) + 1;
      wordTokens.push({ word, line: idx + 1, startCol: col, endCol: col + m[1].length });
    }
  }

  const issues: SpellIssue[] = [];

  if (useHunspell && wordTokens.length > 0) {
    const uniqueWords = Array.from(new Set(wordTokens.map((t) => t.word)));
    const proc = spawnSync("hunspell", ["-d", "en_US", "-a"], {
      input: uniqueWords.join("\n") + "\n",
      encoding: "utf-8",
      timeout: 5000,
    });
    const sugMap = new Map<string, string[]>();
    if (proc.status === 0 && proc.stdout) {
      for (const line of proc.stdout.split("\n")) {
        if (line.startsWith("& ")) {
          const colonIdx = line.indexOf(":");
          const parts = line.slice(2, colonIdx > 0 ? colonIdx : undefined).trim().split(/\s+/);
          const orig = parts[0];
          const sugs = colonIdx > 0
            ? line.slice(colonIdx + 1).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 5)
            : [];
          if (orig) sugMap.set(orig, sugs);
        } else if (line.startsWith("# ")) {
          const orig = line.slice(2).trim().split(/\s+/)[0];
          if (orig) sugMap.set(orig, []);
        }
      }
    }
    for (const tok of wordTokens) {
      if (sugMap.has(tok.word)) {
        issues.push({
          word: tok.word,
          line: tok.line,
          startColumn: tok.startCol,
          endColumn: tok.endCol,
          suggestions: sugMap.get(tok.word) || [],
        });
        if (issues.length >= maxIssues) break;
      }
    }
    return { ok: true, engine: "hunspell", issues };
  }

  if (sysDict) {
    for (const tok of wordTokens) {
      const lower = tok.word.toLowerCase();
      if (sysDict.has(lower)) continue;
      issues.push({
        word: tok.word,
        line: tok.line,
        startColumn: tok.startCol,
        endColumn: tok.endCol,
        suggestions: [],
      });
      if (issues.length >= maxIssues) break;
    }
    return { ok: true, engine: "system-dict", issues };
  }

  return { ok: true, engine: "unavailable", issues: [] };
}
