export interface ParsedDiagnosticItem {
  file?: string;
  line?: number;
  type?: string;
  message: string;
  detail?: string;
}

export interface ParsedDiagnosticsResult {
  errors: ParsedDiagnosticItem[];
  warnings: ParsedDiagnosticItem[];
  totalErrors: number;
  totalWarnings: number;
  truncated: boolean;
}

/**
 * Tracks the active TeX input file stack by scanning balanced parentheses in a log line.
 */
function updateTexFileStack(line: string, fileStack: string[]): void {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "(") {
      const rest = line.slice(i + 1);
      const pathMatch = rest.match(/^((?:\.\/|\/)?[^\s()[\]{}]+\.(?:tex|sty|cls|bib|bbl|aux|fd|def|cfg|clo))\b/i);
      if (pathMatch) {
        const normalized = pathMatch[1].replace(/^\.\//, "");
        fileStack.push(normalized);
        i += pathMatch[1].length;
      } else {
        fileStack.push("");
      }
    } else if (ch === ")" && fileStack.length > 0) {
      fileStack.pop();
    }
  }
}

function currentActiveFile(fileStack: string[]): string | undefined {
  for (let i = fileStack.length - 1; i >= 0; i--) {
    if (fileStack[i] && fileStack[i].endsWith(".tex")) {
      return fileStack[i];
    }
  }
  for (let i = fileStack.length - 1; i >= 0; i--) {
    if (fileStack[i]) {
      return fileStack[i];
    }
  }
  return undefined;
}

/**
 * Parses LaTeX / latexmk / BibTeX / Biber logs with file stack tracking and full diagnostic counts.
 */
export function parseLatexDiagnostics(log: string, limit = 100): ParsedDiagnosticsResult {
  const errors: ParsedDiagnosticItem[] = [];
  const warnings: ParsedDiagnosticItem[] = [];
  const lines = log.split("\n");
  const fileStack: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    updateTexFileStack(line, fileStack);
    const activeFile = currentActiveFile(fileStack);

    // 1. -file-line-error pattern: ./main.tex:42: Undefined control sequence.
    const fileLineMatch = line.match(/^(?:(?:\.\/)?([a-zA-Z0-9_\-./]+\.(?:tex|sty|cls|bib))):(\d+):\s*(.+)$/);
    if (fileLineMatch) {
      const nextLine = lines[i + 1]?.trim();
      errors.push({
        file: fileLineMatch[1],
        line: parseInt(fileLineMatch[2], 10),
        type: "LaTeX Error",
        message: fileLineMatch[3].trim(),
        detail: nextLine && !nextLine.startsWith("l.") ? nextLine : undefined,
      });
      continue;
    }

    // 2. Classic ! TeX panic error followed by optional l.<num> line
    if (line.startsWith("! ")) {
      let parsedLineNum: number | undefined;
      let detailLine: string | undefined;
      for (let j = i + 1; j <= Math.min(i + 6, lines.length - 1); j++) {
        const candidate = lines[j].trim();
        const lineNumMatch = candidate.match(/^l\.(\d+)\s*(.*)$/);
        if (lineNumMatch) {
          parsedLineNum = parseInt(lineNumMatch[1], 10);
          detailLine = lineNumMatch[2]?.trim() || detailLine;
          break;
        }
        if (!detailLine && candidate) {
          detailLine = candidate;
        }
      }
      errors.push({
        file: activeFile,
        line: parsedLineNum,
        type: "TeX Error",
        message: line.slice(2).trim(),
        detail: detailLine,
      });
      continue;
    }

    // 3. Runaway argument / Biber ERROR
    if (line.startsWith("Runaway argument?") || /^ERROR\s+-\s+/.test(line)) {
      errors.push({
        file: activeFile,
        type: line.startsWith("ERROR") ? "Biber Error" : "TeX Error",
        message: line.trim(),
      });
      continue;
    }

    // 4. LaTeX / Package / Class warnings
    if (/(?:LaTeX|Package|Class)(?:\s+[^\s:]+)?\s+Warning:/i.test(line)) {
      const warnMatch = line.match(/^(.*?Warning:\s*.+?)(?: on input line (\d+))?\.?$/);
      const inlineLineMatch = line.match(/on input line (\d+)/);
      warnings.push({
        file: activeFile,
        type: line.startsWith("Package") ? "Package Warning" : line.startsWith("Class") ? "Class Warning" : "LaTeX Warning",
        message: (warnMatch ? warnMatch[1] : line).trim(),
        line: inlineLineMatch ? parseInt(inlineLineMatch[1], 10) : undefined,
      });
      continue;
    }

    // 5. BibTeX / Biber warnings
    if (/^(?:WARN\s+-\s+|Warning--)/.test(line)) {
      warnings.push({
        file: activeFile,
        type: "Bibliography Warning",
        message: line.trim(),
      });
      continue;
    }

    // 6. Overfull / Underfull hbox / vbox
    if (line.startsWith("Overfull \\") || line.startsWith("Underfull \\")) {
      const boxMatch = line.match(/^(Overfull|Underfull)\s*(\\[hv]box)\s*\((.+?)\)(?: in paragraph at lines (\d+)--(\d+)| at line (\d+))?/);
      const lineNum = boxMatch?.[4] || boxMatch?.[6];
      warnings.push({
        file: activeFile,
        type: `${boxMatch ? boxMatch[1] : ""} ${boxMatch ? boxMatch[2] : ""}`.trim(),
        message: line.trim(),
        line: lineNum ? parseInt(lineNum, 10) : undefined,
        detail: boxMatch?.[3],
      });
      continue;
    }
  }

  const totalErrors = errors.length;
  const totalWarnings = warnings.length;
  const truncated = totalErrors > limit || totalWarnings > limit;

  return {
    errors: errors.slice(0, limit),
    warnings: warnings.slice(0, limit),
    totalErrors,
    totalWarnings,
    truncated,
  };
}

export interface LogFilterOptions {
  errorsOnly?: boolean;
  warningsOnly?: boolean;
  grep?: string;
  startLine?: number;
  endLine?: number;
  lines?: number;
  maxOutputLines?: number;
}

/**
 * Filters a compilation log by severity, regex/substring query, line range, or tail count.
 */
export function filterCompilationLog(
  rawLog: string,
  options: LogFilterOptions
): { log: string; totalLines: number; returnedLines: number; truncated: boolean } {
  const allLines = rawLog.split("\n");
  const totalLines = allLines.length;
  let working = allLines.map((text, idx) => ({ num: idx + 1, text }));

  if (options.startLine || options.endLine) {
    const start = Math.max(1, options.startLine || 1);
    const end = Math.min(totalLines, options.endLine || totalLines);
    working = working.slice(start - 1, end);
  }

  if (options.errorsOnly) {
    working = working.filter((entry) =>
      /:\d+:\s|^!\s|Fatal error|Emergency stop|Runaway argument|^ERROR\s+-/i.test(entry.text)
    );
  } else if (options.warningsOnly) {
    working = working.filter((entry) =>
      /warning:|warning--|overfull|underfull|undefined|rerun|^WARN\s+-/i.test(entry.text)
    );
  }

  if (options.grep) {
    const needle = options.grep;
    let regex: RegExp | null = null;
    try {
      regex = new RegExp(needle, "i");
    } catch {
      regex = null;
    }
    working = working.filter((entry) =>
      regex ? regex.test(entry.text) : entry.text.toLowerCase().includes(needle.toLowerCase())
    );
  }

  if (options.lines && options.lines > 0) {
    working = working.slice(Math.max(0, working.length - options.lines));
  }

  const maxLines = options.maxOutputLines && options.maxOutputLines > 0 ? options.maxOutputLines : 500;
  let truncated = false;
  if (working.length > maxLines) {
    working = working.slice(working.length - maxLines);
    truncated = true;
  }

  const formatted = options.startLine || options.endLine || options.errorsOnly || options.warningsOnly || options.grep
    ? working.map((w) => `${w.num}: ${w.text}`).join("\n")
    : working.map((w) => w.text).join("\n");

  return {
    log: formatted,
    totalLines,
    returnedLines: working.length,
    truncated,
  };
}
