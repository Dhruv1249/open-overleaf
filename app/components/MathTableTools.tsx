"use client";

import React, { useEffect, useState } from "react";
import { SYMBOL_PALETTE_GROUPS } from "../lib/latex-completions";

export interface EditorPreferences {
  fontSize: number;
  wordWrap: "on" | "off";
  tabSize: number;
  lineNumbers: "on" | "relative";
  minimap: boolean;
  spellcheck: boolean;
  mathPreview: boolean;
}

export const DEFAULT_EDITOR_PREFS: EditorPreferences = {
  fontSize: 14,
  wordWrap: "on",
  tabSize: 2,
  lineNumbers: "on",
  minimap: false,
  spellcheck: true,
  mathPreview: true,
};

let katexLoaderPromise: Promise<any> | null = null;

function loadKatex(): Promise<any> {
  if (typeof window === "undefined") return Promise.reject(new Error("Browser only"));
  const win = window as any;
  if (win.katex) return Promise.resolve(win.katex);
  if (katexLoaderPromise) return katexLoaderPromise;

  katexLoaderPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-oo-katex="1"]')) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css";
      link.setAttribute("data-oo-katex", "1");
      document.head.appendChild(link);
    }

    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js";
    script.async = true;
    script.onload = () => {
      if ((window as any).katex) resolve((window as any).katex);
      else reject(new Error("KaTeX failed to initialize"));
    };
    script.onerror = () => {
      katexLoaderPromise = null;
      reject(new Error("Could not load KaTeX CSS/JS"));
    };
    document.head.appendChild(script);
  });

  return katexLoaderPromise;
}

/**
 * Extracts the LaTeX math expression surrounding a 1-indexed line/column cursor, if any.
 */
export function extractMathAtCursor(text: string, lineNumber: number, column: number): { tex: string; displayMode: boolean } | null {
  if (!text) return null;
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < Math.min(lineNumber - 1, lines.length); i++) {
    offset += lines[i].length + 1;
  }
  offset += Math.max(0, column - 1);

  const windowStart = Math.max(0, offset - 1200);
  const windowEnd = Math.min(text.length, offset + 1200);
  const slice = text.slice(windowStart, windowEnd);
  const relCursor = offset - windowStart;

  const patterns: Array<{ regex: RegExp; displayMode: boolean }> = [
    { regex: /\$\$([\s\S]*?)\$\$/g, displayMode: true },
    { regex: /\\\[([\s\S]*?)\\\]/g, displayMode: true },
    { regex: /\\begin\{(?:equation|align|gather|multline)\*?\}[\s\S]*?\\end\{(?:equation|align|gather|multline)\*?\}/g, displayMode: true },
    { regex: /\\\(([\s\S]*?)\\\)/g, displayMode: false },
    { regex: /(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, displayMode: false },
  ];

  for (const { regex, displayMode } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(slice)) !== null) {
      const s = m.index;
      const e = s + m[0].length;
      if (relCursor >= s && relCursor <= e) {
        const inner = (m[1] !== undefined ? m[1] : m[0])
          .replace(/\\begin\{(?:equation|align|gather|multline)\*?\}/g, "\\begin{aligned}")
          .replace(/\\end\{(?:equation|align|gather|multline)\*?\}/g, "\\end{aligned}")
          .trim();
        if (inner) return { tex: inner, displayMode };
      }
    }
  }
  return null;
}

/**
 * Compact live KaTeX formula preview bar rendered when cursor rests inside a LaTeX math block.
 */
export function MathPreviewStrip({ formula }: { formula: { tex: string; displayMode: boolean } | null }) {
  const [html, setHtml] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!formula?.tex) {
      setHtml("");
      setErr(null);
      return;
    }
    let active = true;
    loadKatex()
      .then((katex) => {
        if (!active) return;
        const rendered = katex.renderToString(formula.tex, {
          displayMode: formula.displayMode,
          throwOnError: false,
          strict: false,
        });
        setHtml(rendered);
        setErr(null);
      })
      .catch((e: any) => {
        if (active) setErr(e.message);
      });
    return () => { active = false; };
  }, [formula]);

  if (!formula || (!html && !err)) return null;

  return (
    <div
      style={{
        padding: "6px 12px",
        borderTop: "1px solid var(--border-subtle, #2d333b)",
        background: "var(--surface-panel, #161b22)",
        display: "flex",
        alignItems: "center",
        gap: 10,
        overflowX: "auto",
        maxHeight: 96,
        flexShrink: 0,
      }}
    >
      <span style={{ fontSize: "0.68rem", textTransform: "uppercase", color: "var(--lamp, #c8a96e)", fontWeight: 700, flexShrink: 0 }}>
        ∑ Math
      </span>
      {err ? (
        <span style={{ fontSize: "0.75rem", color: "var(--quill-muted)" }}>{err}</span>
      ) : (
        <div
          style={{ fontSize: "0.95rem", color: "var(--quill-primary, #e6edf3)" }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  );
}

/**
 * Popover displaying grouped LaTeX math symbols that insert cleanly at cursor.
 */
export function SymbolPalettePopover({
  onInsert,
  onClose,
}: {
  onInsert: (latex: string) => void;
  onClose: () => void;
}) {
  return (
    <div
      style={{
        position: "absolute",
        top: "calc(100% + 4px)",
        left: 0,
        zIndex: 70,
        width: 310,
        maxHeight: 320,
        overflowY: "auto",
        background: "var(--surface-panel, #161b22)",
        border: "1px solid var(--border-subtle, #30363d)",
        borderRadius: 8,
        padding: 10,
        boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: "0.74rem", fontWeight: 700, color: "var(--quill-primary)" }}>LaTeX Symbols</span>
        <button type="button" className="btn-sm" style={{ padding: "1px 6px", fontSize: "0.7rem" }} onClick={onClose}>✕</button>
      </div>
      {SYMBOL_PALETTE_GROUPS.map((group) => (
        <div key={group.title} style={{ marginBottom: 8 }}>
          <div style={{ fontSize: "0.68rem", color: "var(--quill-muted)", marginBottom: 4 }}>{group.title}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 4 }}>
            {group.items.map((item) => (
              <button
                key={item.latex}
                type="button"
                title={`${item.name}: ${item.latex}`}
                onClick={() => onInsert(item.latex)}
                style={{
                  padding: "4px 2px",
                  borderRadius: 4,
                  border: "1px solid var(--border-subtle, #2d333b)",
                  background: "var(--surface-input, #0d1117)",
                  color: "var(--quill-primary, #e6edf3)",
                  fontSize: "0.9rem",
                  cursor: "pointer",
                }}
              >
                {item.glyph}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Converts CSV, TSV, or Markdown pipe table text into a formatted `booktabs` LaTeX table.
 */
export function convertDelimitedTableToLatex(params: {
  rawText: string;
  caption?: string;
  label?: string;
  useBooktabs?: boolean;
}): string {
  const { rawText, caption = "Table Caption", label = "tab:data", useBooktabs = true } = params;
  const rawLines = rawText
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length === 0) return "";

  const isMarkdownPipe = rawLines[0].includes("|");
  const rows: string[][] = [];

  for (const line of rawLines) {
    if (isMarkdownPipe) {
      if (/^\|?[\s:\-|]+\|?$/.test(line) && line.includes("-")) continue; // Skip MD separator row
      const cells = line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      rows.push(cells);
    } else if (line.includes("\t")) {
      rows.push(line.split("\t").map((c) => c.trim()));
    } else {
      rows.push(line.split(",").map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
    }
  }

  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const alignSpec = "l" + "c".repeat(Math.max(0, colCount - 1));

  const formatRow = (r: string[]) => {
    const padded = Array.from({ length: colCount }, (_, i) => (r[i] ?? "").replace(/([_%&#])/g, "\\$1"));
    return `    ${padded.join(" & ")} \\\\`;
  };

  const lines: string[] = [
    "\\begin{table}[htbp]",
    "  \\centering",
    `  \\caption{${caption}}`,
    `  \\label{${label}}`,
    `  \\begin{tabular}{${alignSpec}}`,
    useBooktabs ? "    \\toprule" : "    \\hline",
    formatRow(rows[0]),
    useBooktabs ? "    \\midrule" : "    \\hline",
    ...rows.slice(1).map(formatRow),
    useBooktabs ? "    \\bottomrule" : "    \\hline",
    "  \\end{tabular}",
    "\\end{table}",
  ];

  return lines.join("\n");
}

/**
 * Interactive modal to generate LaTeX tables from CSV, TSV, Markdown pipe tables, or grid presets.
 */
export function TableImporterModal({
  onInsert,
  onClose,
}: {
  onInsert: (latexTable: string) => void;
  onClose: () => void;
}) {
  const [rawText, setRawText] = useState("Model, Accuracy, F1\nBaseline, 88.2%, 0.87\nProposed, 94.6%, 0.94");
  const [caption, setCaption] = useState("Experimental comparison");
  const [label, setLabel] = useState("tab:results");
  const [useBooktabs, setUseBooktabs] = useState(true);

  const previewLatex = convertDelimitedTableToLatex({ rawText, caption, label, useBooktabs });

  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 95, background: "rgba(0,0,0,0.65)", display: "grid", placeItems: "center", padding: 16 }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(680px, 96vw)",
          background: "var(--surface-panel, #161b22)",
          border: "1px solid var(--border-subtle, #30363d)",
          borderRadius: 10,
          padding: 18,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ margin: 0, fontSize: "0.95rem" }}>Table Builder &amp; CSV / Markdown Importer</h3>
          <button type="button" className="btn-sm" onClick={onClose}>✕</button>
        </div>
        <div style={{ fontSize: "0.75rem", color: "var(--quill-muted)" }}>
          Paste CSV, Excel tab-separated data, or a Markdown table to convert into clean LaTeX.
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "center" }}>
          <input
            type="text"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Caption"
            style={{ padding: "5px 8px", borderRadius: 5, border: "1px solid var(--border-subtle)", background: "var(--surface-input, #0d1117)", color: "var(--quill)", fontSize: "0.8rem" }}
          />
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="tab:label"
            style={{ padding: "5px 8px", borderRadius: 5, border: "1px solid var(--border-subtle)", background: "var(--surface-input, #0d1117)", color: "var(--quill)", fontSize: "0.8rem", fontFamily: "var(--font-mono)" }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: "0.78rem", color: "var(--quill)" }}>
            <input type="checkbox" checked={useBooktabs} onChange={(e) => setUseBooktabs(e.target.checked)} />
            booktabs
          </label>
        </div>
        <textarea
          rows={5}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          style={{
            width: "100%",
            padding: 8,
            borderRadius: 6,
            border: "1px solid var(--border-subtle)",
            background: "var(--surface-input, #0d1117)",
            color: "var(--quill)",
            fontFamily: "var(--font-mono)",
            fontSize: "0.78rem",
            boxSizing: "border-box",
          }}
        />
        <pre
          style={{
            margin: 0,
            padding: 10,
            borderRadius: 6,
            background: "#0d1117",
            border: "1px solid var(--border-subtle)",
            fontSize: "0.74rem",
            maxHeight: 160,
            overflow: "auto",
            color: "#9cdcfe",
          }}
        >
          {previewLatex}
        </pre>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn-sm" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn-sm btn-primary"
            disabled={!previewLatex}
            onClick={() => {
              onInsert(`\n${previewLatex}\n`);
              onClose();
            }}
          >
            Insert into Editor
          </button>
        </div>
      </div>
    </div>
  );
}
