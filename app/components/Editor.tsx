"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import EditorMono, { DiffEditor } from "@monaco-editor/react";
import { diffLines } from "diff";
import {
  LATEX_COMMANDS,
  ENVIRONMENTS,
  PACKAGES,
  DOCUMENT_CLASSES,
  BIBTEX_SNIPPETS,
  type LatexCompletion,
} from "../lib/latex-completions";
import { parseDocumentCommands, buildInsertText, type ParsedCommand } from "../lib/latex-doc-parser";
import {
  DEFAULT_EDITOR_PREFS,
  extractMathAtCursor,
  MathPreviewStrip,
  SymbolPalettePopover,
  TableImporterModal,
  type EditorPreferences,
} from "./MathTableTools";
import type { ProjectSymbolsIndex } from "@/lib/project-symbols";
import type { SpellIssue } from "@/lib/spellcheck";

const ACCEPT_COMMAND_ID = "open-overleaf.acceptHunk";
const REJECT_COMMAND_ID = "open-overleaf.rejectHunk";

// ── Language detection ────────────────────────────────────────────────────────
function getLanguage(filename?: string): string {
  if (!filename) return "latex";
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  return ({
    tex: "latex", cls: "latex", sty: "latex", ltx: "latex",
    bib: "bibtex",
    md: "markdown", markdown: "markdown", mmd: "markdown", mermaid: "markdown",
    json: "json", yaml: "yaml", yml: "yaml",
    py: "python", js: "javascript", ts: "typescript",
    sh: "shell", txt: "plaintext",
  } as Record<string, string>)[ext] || "plaintext";
}

// ── LSP file URI (bridge translates to disk path transparently) ───────────────
function fileUri(project: string, path: string) {
  return `file:///workspace/${project}/${path}`;
}

// ── Monaco Monarch tokenizer for LaTeX ────────────────────────────────────────
function registerLatex(monaco: any) {
  if (monaco.languages.getLanguages().some((l: any) => l.id === "latex")) return;
  monaco.languages.register({ id: "latex", extensions: [".tex", ".cls", ".sty"], aliases: ["LaTeX", "TeX"] });

  monaco.languages.setMonarchTokensProvider("latex", {
    defaultToken: "",
    tokenizer: {
      root: [
        [/%.*$/, "comment"],
        [/\$\$/, { token: "string.math", next: "@displayMath" }],
        [/\$/, { token: "string.math", next: "@inlineMath" }],
        [/\\(begin|end)\s*\{[^}]*\}/, "keyword.control"],
        [/\\[a-zA-Z@]+\*?/, "keyword"],
        [/[{}]/, "delimiter.curly"],
        [/[\[\]]/, "delimiter.square"],
        [/[0-9]+(\.[0-9]+)?/, "number"],
        [/[_^]/, "keyword.operator"],
      ],
      displayMath: [
        [/\$\$/, { token: "string.math", next: "@pop" }],
        [/\\[a-zA-Z]+\*?/, "keyword.math"],
        [/[_^{}]/, "keyword.operator"],
        [/./, "string.math"],
      ],
      inlineMath: [
        [/\$/, { token: "string.math", next: "@pop" }],
        [/\\[a-zA-Z]+\*?/, "keyword.math"],
        [/[_^{}]/, "keyword.operator"],
        [/./, "string.math"],
      ],
    },
  });

  monaco.languages.setLanguageConfiguration("latex", {
    brackets: [["{", "}"], ["[", "]"], ["(", ")"]],
    comments: { lineComment: "%" },
    autoClosingPairs: [
      { open: "{", close: "}" }, { open: "[", close: "]" },
      { open: "(", close: ")" }, { open: "$", close: "$" },
    ],
    surroundingPairs: [
      { open: "{", close: "}" }, { open: "[", close: "]" }, { open: "$", close: "$" },
    ],
    indentationRules: {
      increaseIndentPattern: /\\begin\{[^}]*\}/,
      decreaseIndentPattern: /\\end\{[^}]*\}/,
    },
  });
}

function registerBibtex(monaco: any) {
  if (monaco.languages.getLanguages().some((l: any) => l.id === "bibtex")) return;
  monaco.languages.register({ id: "bibtex", extensions: [".bib"], aliases: ["BibTeX"] });
  monaco.languages.setMonarchTokensProvider("bibtex", {
    defaultToken: "",
    tokenizer: {
      root: [
        [/@[a-zA-Z]+/, "keyword"],
        [/[{}]/, "delimiter.curly"],
        [/"[^"]*"/, "string"],
        [/[a-zA-Z0-9_]+(?=\s*=)/, "variable"],
        [/#.*$/, "comment"],
      ],
    },
  });
}

// ── Monaco themes ─────────────────────────────────────────────────────────────
function defineThemes(monaco: any) {
  const darkRules = [
    { token: "keyword",          foreground: "c8a96e", fontStyle: "bold" },
    { token: "keyword.control",  foreground: "e09050", fontStyle: "bold" },
    { token: "keyword.math",     foreground: "c8a96e" },
    { token: "keyword.operator", foreground: "c8a96e" },
    { token: "comment",          foreground: "4a5568", fontStyle: "italic" },
    { token: "string.math",      foreground: "6ec88a" },
    { token: "delimiter.curly",  foreground: "8899aa" },
    { token: "delimiter.square", foreground: "8899aa" },
    { token: "number",           foreground: "a0c8a0" },
    { token: "variable",         foreground: "78b4c8" },
    { token: "string",           foreground: "98c8a0" },
  ];
  monaco.editor.defineTheme("oo-dark", {
    base: "vs-dark", inherit: true, rules: darkRules,
    colors: {
      "editor.background":                "#0d0f14",
      "editor.foreground":                "#d8d4c8",
      "editor.lineHighlightBackground":   "#14181f",
      "editorLineNumber.foreground":      "#3a4050",
      "editorLineNumber.activeForeground":"#c8a96e",
      "editor.selectionBackground":       "#c8a96e22",
      "editor.wordHighlightBackground":   "#c8a96e15",
      "editorCursor.foreground":          "#c8a96e",
      "editorIndentGuide.background1":    "#1e2230",
      "editorBracketMatch.background":    "#c8a96e20",
      "editorBracketMatch.border":        "#c8a96e",
      "editorError.foreground":           "#cc5555",
      "editorWarning.foreground":         "#c8a96e",
      "editorInfo.foreground":            "#6ab4c8",
    },
  });
  monaco.editor.defineTheme("oo-light", {
    base: "vs", inherit: true,
    rules: [
      { token: "keyword",          foreground: "7a5a18", fontStyle: "bold" },
      { token: "keyword.control",  foreground: "905020", fontStyle: "bold" },
      { token: "keyword.math",     foreground: "7a5a18" },
      { token: "keyword.operator", foreground: "7a5a18" },
      { token: "comment",          foreground: "888888", fontStyle: "italic" },
      { token: "string.math",      foreground: "2a7a4a" },
      { token: "delimiter.curly",  foreground: "667788" },
      { token: "delimiter.square", foreground: "667788" },
      { token: "number",           foreground: "2a6a2a" },
      { token: "variable",         foreground: "286090" },
      { token: "string",           foreground: "307830" },
    ],
    colors: {
      "editor.background":                "#faf7f0",
      "editor.foreground":                "#2a2520",
      "editor.lineHighlightBackground":   "#f2ede4",
      "editorLineNumber.foreground":      "#b8b0a4",
      "editorLineNumber.activeForeground":"#7a5a18",
      "editor.selectionBackground":       "#c8a96e33",
      "editor.wordHighlightBackground":   "#c8a96e18",
      "editorCursor.foreground":          "#7a5a18",
      "editorBracketMatch.background":    "#c8a96e25",
      "editorBracketMatch.border":        "#c8a96e",
      "editorError.foreground":           "#aa2222",
      "editorWarning.foreground":         "#886600",
      "editorInfo.foreground":            "#206090",
    },
  });
}

function getMonacoTheme(): string {
  return document.documentElement.classList.contains("theme-light") ? "oo-light" : "oo-dark";
}

// ── One-time provider registration guard ─────────────────────────────────────
const _registeredProviders = new WeakSet<object>();

function registerProvidersOnce(monaco: any, getModel: () => any, getLsp: () => LspClient | null) {
  if (_registeredProviders.has(monaco)) return;
  _registeredProviders.add(monaco);

  const CIK = monaco.languages.CompletionItemKind;
  const CITR = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;

  const kindMap: Record<string, number> = {
    Function: CIK.Function,
    Keyword:  CIK.Keyword,
    Constant: CIK.Constant,
    Snippet:  CIK.Snippet,
    Value:    CIK.Value,
    Module:   CIK.Module,
  };

  // ── LaTeX command, citation, ref, path & environment completions ──────────
  monaco.languages.registerCompletionItemProvider("latex", {
    triggerCharacters: ["\\", "{", ",", "/"],
    provideCompletionItems: (model: any, position: any) => {
      const lineText = model.getLineContent(position.lineNumber);
      const textToCursor = lineText.slice(0, position.column - 1);
      const projectSymbols = ((window as any).__ooProjectSymbols ?? null) as ProjectSymbolsIndex | null;

      // Helper for brace argument token replacement range (after '{' or ',')
      const getBraceTokenRange = (capturedTail: string) => {
        const lastComma = capturedTail.lastIndexOf(",");
        const afterComma = lastComma >= 0 ? capturedTail.slice(lastComma + 1) : capturedTail;
        const trimmedStart = afterComma.replace(/^\s+/, "");
        const startColumn = Math.max(1, position.column - trimmedStart.length);
        return {
          typed: trimmedStart.toLowerCase(),
          range: {
            startLineNumber: position.lineNumber,
            endLineNumber: position.lineNumber,
            startColumn,
            endColumn: position.column,
          },
        };
      };

      // ── Context: inside \cite{...}, \citep{...}, \citet{...}, etc. ─────────
      const citeCtx = textToCursor.match(/\\(?:[a-zA-Z]*cite[a-zA-Z]*)\*?(?:\[[^\]]*\])*\{([^}]*)$/);
      if (citeCtx && projectSymbols?.citations?.length) {
        const { typed, range } = getBraceTokenRange(citeCtx[1]);
        const matched = projectSymbols.citations.filter((c) => {
          if (!typed) return true;
          const hay = `${c.key} ${c.author} ${c.title} ${c.year}`.toLowerCase();
          return hay.includes(typed);
        });
        return {
          suggestions: matched.map((c, idx) => ({
            label: c.key,
            filterText: `${c.key} ${c.author} ${c.title} ${c.year}`,
            kind: CIK.Reference ?? CIK.Value,
            detail: `${c.author ? c.author.split(",")[0] : c.entryType}${c.year ? ` (${c.year})` : ""} · ${c.file}`,
            documentation: c.title ? { value: `**${c.title}**\n\n${c.author || ""}`, isTrusted: true } : undefined,
            insertText: c.key,
            range,
            sortText: c.key.toLowerCase().startsWith(typed)
              ? `0${c.key}`
              : `1${String(idx).padStart(4, "0")}${c.key}`,
          })),
        };
      }

      // ── Context: inside \ref{...}, \eqref{...}, \autoref{...}, \cref{...} ─
      const refCtx = textToCursor.match(/\\(?:auto|eq|page|name|c|C)?ref\*?\{([^}]*)$/);
      if (refCtx) {
        const { typed, range } = getBraceTokenRange(refCtx[1]);
        const labelMap = new Map<string, { name: string; file: string; line: number; context: string }>();

        // Include live labels from unsaved editor buffer first
        const docLines = model.getValue().split("\n");
        let recentCtx = "";
        for (let i = 0; i < docLines.length; i++) {
          const sec = docLines[i].match(/\\(?:section|subsection|caption)\*?\{([^}]+)\}/);
          if (sec) recentCtx = sec[1];
          for (const m of docLines[i].matchAll(/\\label\{([^}]+)\}/g)) {
            const lbl = m[1].trim();
            labelMap.set(lbl, { name: lbl, file: "current file", line: i + 1, context: recentCtx || docLines[i].trim() });
          }
        }
        for (const lbl of projectSymbols?.labels || []) {
          if (!labelMap.has(lbl.name)) labelMap.set(lbl.name, lbl);
        }

        const matched = Array.from(labelMap.values()).filter((l) =>
          !typed || l.name.toLowerCase().includes(typed) || l.context.toLowerCase().includes(typed)
        );
        return {
          suggestions: matched.map((l) => ({
            label: l.name,
            filterText: `${l.name} ${l.context}`,
            kind: CIK.Constant,
            detail: `${l.file}:${l.line}`,
            documentation: l.context ? { value: l.context, isTrusted: true } : undefined,
            insertText: l.name,
            range,
            sortText: l.name.toLowerCase().startsWith(typed) ? `0${l.name}` : `1${l.name}`,
          })),
        };
      }

      // ── Context: inside \includegraphics[...]{...} → image files ─────────
      const imgCtx = textToCursor.match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]*)$/);
      if (imgCtx && projectSymbols?.imageFiles?.length) {
        const { typed, range } = getBraceTokenRange(imgCtx[1]);
        const matched = projectSymbols.imageFiles.filter((p) => !typed || p.toLowerCase().includes(typed));
        return {
          suggestions: matched.map((p) => ({
            label: p,
            filterText: p,
            kind: CIK.File ?? CIK.Value,
            detail: "project image asset",
            insertText: p,
            range,
            sortText: p.toLowerCase().startsWith(typed) ? `0${p}` : `1${p}`,
          })),
        };
      }

      // ── Context: inside \input{...} / \include{...} / \subfile{...} ───────
      const inputCtx = textToCursor.match(/\\(?:input|include|subfile)\{([^}]*)$/);
      if (inputCtx && projectSymbols?.texFiles?.length) {
        const { typed, range } = getBraceTokenRange(inputCtx[1]);
        const matched = projectSymbols.texFiles.filter((p) => !typed || p.toLowerCase().includes(typed));
        return {
          suggestions: matched.map((p) => {
            const withoutExt = p.replace(/\.tex$/i, "");
            return {
              label: withoutExt,
              filterText: p,
              kind: CIK.File ?? CIK.Module,
              detail: p,
              insertText: withoutExt,
              range,
              sortText: p.toLowerCase().startsWith(typed) ? `0${p}` : `1${p}`,
            };
          }),
        };
      }

      // ── Context: inside \bibliography{...} / \addbibresource{...} ─────────
      const bibCtx = textToCursor.match(/\\(?:bibliography|addbibresource)\{([^}]*)$/);
      if (bibCtx && projectSymbols?.bibFiles?.length) {
        const isResource = bibCtx[0].startsWith("\\addbibresource");
        const { typed, range } = getBraceTokenRange(bibCtx[1]);
        const matched = projectSymbols.bibFiles.filter((p) => !typed || p.toLowerCase().includes(typed));
        return {
          suggestions: matched.map((p) => {
            const val = isResource ? p : p.replace(/\.bib$/i, "");
            return {
              label: val,
              filterText: p,
              kind: CIK.File ?? CIK.Module,
              detail: p,
              insertText: val,
              range,
              sortText: val,
            };
          }),
        };
      }

      // ── Context: inside \begin{...} or \end{...} → show environments ────
      const envCtx = textToCursor.match(/\\(?:begin|end)\{([^}]*)$/);
      if (envCtx) {
        const typed = envCtx[1].toLowerCase();
        const docEnvs = parseDocumentCommands(model.getValue())
          .filter((c: ParsedCommand) => c.isEnv)
          .map((c: ParsedCommand) => c.name);
        const projEnvs = (projectSymbols?.commands || []).filter((c) => c.isEnv).map((c) => c.name);
        const allEnvs = [...new Set([...docEnvs, ...projEnvs, ...ENVIRONMENTS.map((e: { name: string }) => e.name)])];
        const matchedEnvs = allEnvs.filter((e) => e.toLowerCase().includes(typed));
        const wordInfo = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: wordInfo.startColumn, endColumn: wordInfo.endColumn,
        };
        return {
          suggestions: matchedEnvs.map((name) => {
            const envDef = ENVIRONMENTS.find((e: { name: string }) => e.name === name);
            const isDocEnv = docEnvs.includes(name) && !envDef;
            const bodySnip = envDef?.insertBody ?? "  $0";
            const insertText = envCtx[0].startsWith("\\begin")
              ? `${name}}\n${bodySnip}\n\\end{${name}}`
              : `${name}}`;
            return {
              label:      name,
              filterText: name,
              kind:       CIK.Class,
              detail:     envDef?.detail ?? (isDocEnv ? "user-defined environment" : "environment"),
              insertText: insertText,
              insertTextRules: CITR,
              range,
              sortText: name.toLowerCase().startsWith(typed)
                ? (isDocEnv ? `0${name}` : `1${name}`)
                : `2${name}`,
            };
          }),
        };
      }

      // ── Context: inside \usepackage{...} → show package names ───────────
      const pkgCtx = textToCursor.match(/\\usepackage(?:\[[^\]]*\])?\{([^}]*)$/);
      if (pkgCtx) {
        const typed = pkgCtx[1].toLowerCase();
        const wordInfo = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: wordInfo.startColumn, endColumn: wordInfo.endColumn,
        };
        return {
          suggestions: PACKAGES
            .filter((p: string) => p.toLowerCase().includes(typed))
            .map((p: string) => ({
              label: p, filterText: p, insertText: p,
              kind: CIK.Module, detail: "package",
              range,
              sortText: p.toLowerCase().startsWith(typed) ? `0${p}` : `1${p}`,
            })),
        };
      }

      // ── Context: inside \documentclass{...} → show class names ──────────
      const clsCtx = textToCursor.match(/\\documentclass(?:\[[^\]]*\])?\{([^}]*)$/);
      if (clsCtx) {
        const typed = clsCtx[1].toLowerCase();
        const wordInfo = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: wordInfo.startColumn, endColumn: wordInfo.endColumn,
        };
        return {
          suggestions: DOCUMENT_CLASSES
            .filter((c: string) => c.toLowerCase().includes(typed))
            .map((c: string) => ({
              label: c, filterText: c, insertText: c,
              kind: CIK.Class, detail: "document class",
              range,
              sortText: c.toLowerCase().startsWith(typed) ? `0${c}` : `1${c}`,
            })),
        };
      }

      // ── Context: command after \ ─────────────────────────────────────────
      const wordInfo = model.getWordUntilPosition(position);
      const wordStart = wordInfo.startColumn;
      const charBeforeWord = lineText[wordStart - 2];
      if (charBeforeWord !== "\\" && wordInfo.word === "") return { suggestions: [] };

      const prefix = wordInfo.word.toLowerCase();
      const range = {
        startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: wordInfo.startColumn, endColumn: wordInfo.endColumn,
      };

      const docCmds = parseDocumentCommands(model.getValue()).filter((c: ParsedCommand) => !c.isEnv);
      const docCmdNames = new Set(docCmds.map((c) => c.name));
      const projectCmds = (projectSymbols?.commands || []).filter((c) => !c.isEnv && !docCmdNames.has(c.name));

      const userSuggestions = [
        ...docCmds.map((c) => ({ ...c, sourceLabel: "user-defined" })),
        ...projectCmds.map((c) => ({ ...c, sourceLabel: c.file })),
      ]
        .filter((c) => c.name.toLowerCase().includes(prefix))
        .map((c) => ({
          label:           `\\${c.name}`,
          filterText:      c.name,
          kind:            CIK.Function,
          detail:          `${c.sourceLabel} (${c.argCount} arg${c.argCount !== 1 ? "s" : ""})`,
          insertText:      buildInsertText(c.name, c.argCount),
          insertTextRules: c.argCount > 0 ? CITR : 0,
          range,
          sortText:        c.name.toLowerCase().startsWith(prefix) ? `0${c.name}` : `2${c.name}`,
        }));

      const curatedSuggestions = LATEX_COMMANDS
        .filter((cmd: LatexCompletion) => cmd.filterText.toLowerCase().includes(prefix))
        .map((cmd: LatexCompletion, i: number) => ({
          label:           cmd.label,
          filterText:      cmd.filterText,
          kind:            kindMap[cmd.kind] ?? CIK.Function,
          detail:          cmd.detail,
          documentation:   cmd.documentation ? { value: cmd.documentation, isTrusted: true } : undefined,
          insertText:      cmd.insertText,
          insertTextRules: cmd.insertText.includes("$") ? CITR : 0,
          range,
          sortText:        cmd.filterText.toLowerCase().startsWith(prefix)
            ? (cmd.sortText ?? `1${cmd.filterText}${String(i).padStart(4, "0")}`)
            : `3${cmd.filterText}${String(i).padStart(4, "0")}`,
        }));

      return { suggestions: [...userSuggestions, ...curatedSuggestions] };
    },
  });

  // ── BibTeX entry templates (@article, @inproceedings, @book, @misc) ───────
  monaco.languages.registerCompletionItemProvider("bibtex", {
    triggerCharacters: ["@"],
    provideCompletionItems: (model: any, position: any) => {
      const lineText = model.getLineContent(position.lineNumber);
      const before = lineText.slice(0, position.column - 1);
      const atIdx = before.lastIndexOf("@");
      if (atIdx === -1) return { suggestions: [] };
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: atIdx + 1,
        endColumn: position.column,
      };
      return {
        suggestions: BIBTEX_SNIPPETS.map((s) => ({
          label: s.label,
          filterText: s.label,
          kind: CIK.Snippet,
          detail: s.detail,
          insertText: s.insertText,
          insertTextRules: CITR,
          range,
        })),
      };
    },
  });

  // ── Spellcheck Quick-Fix suggestions ──────────────────────────────────────
  monaco.languages.registerCodeActionProvider("latex", {
    provideCodeActions: (model: any, range: any) => {
      const issues: SpellIssue[] = (window as any).__ooSpellIssues || [];
      const actions: any[] = [];
      for (const issue of issues) {
        if (issue.line !== range.startLineNumber) continue;
        if (range.endColumn < issue.startColumn || range.startColumn > issue.endColumn) continue;
        for (const sug of issue.suggestions) {
          actions.push({
            title: `Change "${issue.word}" to "${sug}"`,
            kind: "quickfix",
            isPreferred: sug === issue.suggestions[0],
            edit: {
              edits: [
                {
                  resource: model.uri,
                  textEdit: {
                    range: {
                      startLineNumber: issue.line,
                      startColumn: issue.startColumn,
                      endLineNumber: issue.line,
                      endColumn: issue.endColumn,
                    },
                    text: sug,
                  },
                },
              ],
            },
          });
        }
      }
      return { actions, dispose: () => {} };
    },
  });

  // ── TexLab hover (documentation on hover) ────────────────────────────────
  monaco.languages.registerHoverProvider("latex", {
    provideHover: async (_model: any, position: any) => {
      const client = getLsp();
      const m = getModel();
      if (!client || !m) return null;
      try {
        // Only use TexLab for hover (no completions from TexLab)
        const uri = m.uri?.toString?.() ?? "";
        if (!uri.startsWith("file://")) return null;
        const result = await client.sendRequest("textDocument/hover", {
          textDocument: { uri },
          position: { line: position.lineNumber - 1, character: position.column - 1 },
        });
        if (!result?.contents) return null;
        const raw = result.contents;
        let markdown = "";
        if (typeof raw === "string") markdown = raw;
        else if (Array.isArray(raw)) markdown = raw.map((c: any) => typeof c === "string" ? c : (c.value ?? "")).filter(Boolean).join("\n\n");
        else markdown = String(raw.value ?? "");
        if (!markdown.trim()) return null;
        return { contents: [{ value: markdown, isTrusted: true }] };
      } catch { return null; }
    },
  });
}

// ── TexLab LSP Client (diagnostics + hover only) ──────────────────────────────
class LspClient {
  private ws: WebSocket | null = null;
  private msgId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  private queue: object[] = [];
  private initialized = false;

  connect(project: string): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        let wsUrl = "ws://localhost:3100";
        if (typeof window !== "undefined") {
          if (window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1") {
            const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
            wsUrl = `${protocol}//${window.location.host}/lsp`;
          }
        }
        this.ws = new WebSocket(wsUrl);
      } catch (e) {
        return reject(e);
      }

      this.ws.onopen = async () => {
        try {
          await this._req("initialize", {
            processId: null,
            clientInfo: { name: "open-overleaf", version: "0.1.0" },
            capabilities: {
              textDocument: {
                hover: { contentFormat: ["markdown", "plaintext"] },
                publishDiagnostics: {
                  versionSupport: true,
                  tagSupport: { valueSet: [1, 2] },
                },
                synchronization: { didSave: true },
              },
              workspace: { workspaceFolders: true },
            },
            rootUri: `file:///workspace/${project}`,
            workspaceFolders: [{ uri: `file:///workspace/${project}`, name: project }],
          });
          this._notify("initialized", {});
          this._notify("workspace/didChangeConfiguration", {
            settings: {
              texlab: {
                diagnostics: { delay: 500 },
                chktex: { onOpenAndSave: true, onEdit: false },
              },
            },
          });
          this.initialized = true;
          for (const msg of this.queue) this._send(msg);
          this.queue = [];
          resolve();
        } catch (e) { reject(e); }
      };

      this.ws.onerror = () => {
        console.warn("[lsp] WebSocket error — diagnostics unavailable (is texlab-bridge running on port 3100?)");
        reject(new Error("WebSocket error"));
      };
      this.ws.onclose = () => { this.ws = null; };

      this.ws.onmessage = (event) => {
        let msg: any;
        try { msg = JSON.parse(event.data as string); } catch { return; }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || "LSP error"));
          else resolve(msg.result);
        } else if (msg.method === "textDocument/publishDiagnostics") {
          // Route to the registered handler for this URI
          if (typeof window !== "undefined") {
            const handler = (window as any).__ooDiagHandlers?.get(msg.params?.uri);
            handler?.(msg.params);
          }
        }
      };
    });
  }

  private _send(msg: object) {
    const str = JSON.stringify(msg);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(str);
    else if (!this.initialized) this.queue.push(msg);
  }

  private _req(method: string, params: any): Promise<any> {
    return this.sendRequest(method, params);
  }

  private _notify(method: string, params: any) {
    this._send({ jsonrpc: "2.0", method, params });
  }

  sendRequest(method: string, params: any): Promise<any> {
    const id = this.msgId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._send({ jsonrpc: "2.0", id, method, params });
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`LSP timeout: ${method}`)); }
      }, 8000);
    });
  }

  sendNotification(method: string, params: any) { this._notify(method, params); }

  isConnected() {
    return this.ws !== null &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING);
  }
}

// ── Window-based singleton (survives HMR + React StrictMode) ─────────────────
function getWindowLsp(): LspClient | null {
  return (typeof window !== "undefined") ? (window as any).__ooLspClient ?? null : null;
}
function setWindowLsp(c: LspClient | null) {
  if (typeof window !== "undefined") (window as any).__ooLspClient = c;
}

function getOrConnectLsp(project: string): Promise<LspClient | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  const existing = getWindowLsp();
  if (existing?.isConnected()) return Promise.resolve(existing);
  // Already connecting → share the same promise
  if ((window as any).__ooLspPromise) return (window as any).__ooLspPromise;

  const promise: Promise<LspClient | null> = (async () => {
    try {
      const client = new LspClient();
      await client.connect(project);
      setWindowLsp(client);
      return client;
    } catch {
      setWindowLsp(null);
      return null;
    } finally {
      delete (window as any).__ooLspPromise;
    }
  })();
  (window as any).__ooLspPromise = promise;
  return promise;
}

// ── Editor component ──────────────────────────────────────────────────────────
export interface DiffHunk {
  id: string;
  originalLines: string[];
  modifiedLines: string[];
  status: "pending" | "accepted" | "rejected";
  line: number;
}

export interface Segment {
  type: "unchanged" | "hunk";
  lines: string[];
  modifiedLines?: string[];
  hunkId?: string;
}

export function parseDiff(original: string, proposed: string): { segments: Segment[]; hunks: DiffHunk[] } {
  const normalizedOriginal = (original || "").replace(/\r\n/g, "\n").trimEnd();
  const normalizedProposed = (proposed || "").replace(/\r\n/g, "\n").trimEnd();

  if (normalizedOriginal === normalizedProposed) {
    return {
      segments: [{ type: "unchanged" as const, lines: normalizedProposed ? normalizedProposed.split("\n") : [] }],
      hunks: [],
    };
  }

  const changes = diffLines(normalizedOriginal, normalizedProposed);
  const segments: Segment[] = [];
  const hunks: DiffHunk[] = [];
  let hunkCounter = 0;
  let _originalLine = 1;
  let modifiedLine = 1;

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    const changeLines = change.value.replace(/\r/g, "").split("\n");
    if (changeLines.length > 1 && changeLines[changeLines.length - 1] === "") {
      changeLines.pop();
    }
    if (changeLines.length === 1 && changeLines[0] === "" && (change.added || change.removed)) {
      continue;
    }

    if (!change.added && !change.removed) {
      segments.push({
        type: "unchanged",
        lines: changeLines,
      });
      _originalLine += changeLines.length;
      modifiedLine += changeLines.length;
    } else if (change.removed) {
      const nextChange = i + 1 < changes.length ? changes[i + 1] : null;
      if (nextChange && nextChange.added) {
        const nextLines = nextChange.value.replace(/\r/g, "").split("\n");
        if (nextLines.length > 1 && nextLines[nextLines.length - 1] === "") {
          nextLines.pop();
        }
        hunkCounter++;
        const id = `hunk-${hunkCounter}`;
        hunks.push({
          id,
          originalLines: changeLines,
          modifiedLines: nextLines,
          status: "pending",
          line: modifiedLine,
        });
        segments.push({
          type: "hunk",
          lines: changeLines,
          modifiedLines: nextLines,
          hunkId: id,
        });
        _originalLine += changeLines.length;
        modifiedLine += nextLines.length;
        i++;
      } else {
        hunkCounter++;
        const id = `hunk-${hunkCounter}`;
        hunks.push({
          id,
          originalLines: changeLines,
          modifiedLines: [],
          status: "pending",
          line: modifiedLine,
        });
        segments.push({
          type: "hunk",
          lines: changeLines,
          modifiedLines: [],
          hunkId: id,
        });
        _originalLine += changeLines.length;
      }
    } else if (change.added) {
      hunkCounter++;
      const id = `hunk-${hunkCounter}`;
      hunks.push({
        id,
        originalLines: [],
        modifiedLines: changeLines,
        status: "pending",
        line: modifiedLine,
      });
      segments.push({
        type: "hunk",
        lines: [],
        modifiedLines: changeLines,
        hunkId: id,
      });
      modifiedLine += changeLines.length;
    }
  }

  return { segments, hunks };
}

function reconstruct(segments: Segment[], hunks: DiffHunk[], targetHunkId: string, action: "accept" | "reject") {
  const lines: string[] = [];
  for (const segment of segments) {
    if (segment.type === "unchanged") {
      lines.push(...segment.lines);
    } else {
      const hunk = hunks.find(h => h.id === segment.hunkId);
      if (hunk) {
        if (hunk.id === targetHunkId) {
          if (action === "accept") {
            lines.push(...hunk.modifiedLines);
          } else {
            lines.push(...hunk.originalLines);
          }
        } else {
          lines.push(...hunk.originalLines);
        }
      } else {
        lines.push(...segment.lines);
      }
    }
  }
  return lines.join("\n");
}

type EditorProps = {
  content: string;
  onSave: (newContent: string) => Promise<void>;
  onContentChange?: (content: string) => void;
  filename?: string;
  project?: string;
  filePath?: string;
  pendingDiff?: { original: string; modified: string } | null;
  jumpToLine?: { line: number; nonce: number } | null;
  onForwardSync?: (line: number) => void;
  onAssetUploaded?: (relPath: string) => void;
  onAcceptDiffHunk?: (committedContent: string, remainingModified: string) => void;
  onRejectDiffHunk?: (newEditorText: string) => void;
  onAcceptAllDiffs?: (acceptedContent: string) => void;
  onDiscardAllDiffs?: () => void;
};

export default function Editor({
  content: initial,
  onSave,
  onContentChange,
  filename,
  project,
  filePath,
  pendingDiff,
  jumpToLine,
  onForwardSync,
  onAssetUploaded,
  onAcceptDiffHunk,
  onRejectDiffHunk,
  onAcceptAllDiffs,
  onDiscardAllDiffs,
}: EditorProps) {
  const [value, setValue] = useState(initial || "");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [lspStatus, setLspStatus] = useState<"connecting" | "connected" | "offline">("offline");
  const [editorInstance, setEditorInstance] = useState<any>(null);
  const [prefs, setPrefs] = useState<EditorPreferences>(DEFAULT_EDITOR_PREFS);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [tableModalOpen, setTableModalOpen] = useState(false);
  const [activeMath, setActiveMath] = useState<{ tex: string; displayMode: boolean } | null>(null);
  const [spellCount, setSpellCount] = useState<number>(0);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("oo-editor-prefs");
      if (saved) setPrefs({ ...DEFAULT_EDITOR_PREFS, ...JSON.parse(saved) });
    } catch {}
  }, []);

  const updatePrefs = useCallback((patch: Partial<EditorPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try { localStorage.setItem("oo-editor-prefs", JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  const editorRef  = useRef<any>(null);
  const monacoRef  = useRef<any>(null);
  const lspRef     = useRef<LspClient | null>(null);
  const docVersion = useRef(0);
  const themeObsRef = useRef<MutationObserver | null>(null);
  const activeWidgetsRef = useRef<any[]>([]);
  const activeZonesRef = useRef<string[]>([]);

  const initialRef = useRef(initial);
  const pendingDiffRef = useRef(pendingDiff);
  const onContentChangeRef = useRef(onContentChange);
  const onAssetUploadedRef = useRef(onAssetUploaded);
  const filePathRef = useRef(filePath);
  const projectRef = useRef(project);

  useEffect(() => { initialRef.current = initial; }, [initial]);
  useEffect(() => { pendingDiffRef.current = pendingDiff; }, [pendingDiff]);
  useEffect(() => { onContentChangeRef.current = onContentChange; }, [onContentChange]);
  useEffect(() => { onAssetUploadedRef.current = onAssetUploaded; }, [onAssetUploaded]);
  useEffect(() => { filePathRef.current = filePath; }, [filePath]);
  useEffect(() => { projectRef.current = project; }, [project]);

  const language = getLanguage(filename);

  useEffect(() => {
    if (pendingDiff) {
      setValue(pendingDiff.modified);
    } else {
      setValue(initial || "");
    }
    setDirty(false);
    docVersion.current = 0;
  }, [filename, pendingDiff, initial]);

  useEffect(() => {
    if (!jumpToLine?.line || !editorInstance) return;
    try {
      const targetLine = Math.max(1, jumpToLine.line);
      editorInstance.revealLineInCenter(targetLine);
      editorInstance.setPosition({ lineNumber: targetLine, column: 1 });
      editorInstance.focus();
    } catch {}
  }, [jumpToLine, editorInstance]);

  // Fetch cross-file labels, citations & assets for autocomplete whenever project opens/saves
  useEffect(() => {
    if (!project) {
      if (typeof window !== "undefined") (window as any).__ooProjectSymbols = null;
      return;
    }
    let active = true;
    fetch(`/api/projects/${encodeURIComponent(project)}/symbols`)
      .then((r) => r.json())
      .then((data) => {
        if (active && data?.ok && typeof window !== "undefined") {
          (window as any).__ooProjectSymbols = data;
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [project, filePath, saving]);

  // Apply user editor preferences dynamically to Monaco instance
  useEffect(() => {
    if (!editorInstance) return;
    const isMobileDevice = typeof window !== "undefined" && (window.innerWidth <= 768 || navigator.maxTouchPoints > 0);
    editorInstance.updateOptions({
      fontSize: isMobileDevice ? Math.min(prefs.fontSize, 14) : prefs.fontSize,
      lineHeight: Math.round((isMobileDevice ? Math.min(prefs.fontSize, 14) : prefs.fontSize) * 1.65),
      wordWrap: prefs.wordWrap,
      tabSize: prefs.tabSize,
      lineNumbers: prefs.lineNumbers,
      minimap: { enabled: prefs.minimap },
    });
  }, [editorInstance, prefs]);

  // Debounced LaTeX spellcheck diagnostics + Quick Fix state
  useEffect(() => {
    if (!editorInstance || !monacoRef.current || !project || !prefs.spellcheck || language !== "latex") {
      if (editorInstance && monacoRef.current) {
        const model = editorInstance.getModel();
        if (model) monacoRef.current.editor.setModelMarkers(model, "spellcheck", []);
      }
      if (typeof window !== "undefined") (window as any).__ooSpellIssues = [];
      setSpellCount(0);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(project)}/spellcheck`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: value }),
        });
        const data = await res.json();
        if (cancelled || !data?.ok || !editorRef.current || !monacoRef.current) return;
        const model = editorRef.current.getModel();
        if (!model) return;

        const issues: SpellIssue[] = Array.isArray(data.issues) ? data.issues : [];
        if (typeof window !== "undefined") (window as any).__ooSpellIssues = issues;
        setSpellCount(issues.length);

        const markers = issues.map((iss) => ({
          message: iss.suggestions.length
            ? `Spelling: "${iss.word}" (try: ${iss.suggestions.slice(0, 3).join(", ")})`
            : `Possible typo: "${iss.word}"`,
          severity: monacoRef.current.MarkerSeverity.Info,
          startLineNumber: iss.line,
          startColumn: iss.startColumn,
          endLineNumber: iss.line,
          endColumn: iss.endColumn,
          source: "spellcheck",
        }));
        monacoRef.current.editor.setModelMarkers(model, "spellcheck", markers);
      } catch {}
    }, 1100);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [editorInstance, project, language, value, prefs.spellcheck]);

  // ── TexLab connection for diagnostics ─────────────────────────────────────
  useEffect(() => {
    if (language !== "latex" && language !== "bibtex") return;
    if (!filePath || !project) return;

    let cancelled = false;
    setLspStatus("connecting");
    const uri = fileUri(project, filePath);

    // Register per-file diagnostic handler (routes by URI)
    if (typeof window !== "undefined") {
      if (!(window as any).__ooDiagHandlers) (window as any).__ooDiagHandlers = new Map();
      (window as any).__ooDiagHandlers.set(uri, (params: any) => {
        if (cancelled || !monacoRef.current || !editorRef.current) return;
        const model = editorRef.current.getModel();
        if (!model || params.uri !== uri) return;
        const markers = (params.diagnostics || []).map((d: any) => ({
          message:         d.message,
          severity:        d.severity === 1 ? monacoRef.current.MarkerSeverity.Error
                         : d.severity === 2 ? monacoRef.current.MarkerSeverity.Warning
                         :                    monacoRef.current.MarkerSeverity.Information,
          startLineNumber: (d.range?.start?.line ?? 0) + 1,
          startColumn:     (d.range?.start?.character ?? 0) + 1,
          endLineNumber:   (d.range?.end?.line ?? 0) + 1,
          endColumn:       (d.range?.end?.character ?? 0) + 1,
          source: "texlab",
        }));
        monacoRef.current.editor.setModelMarkers(model, "texlab", markers);
      });
    }

    getOrConnectLsp(project).then((client) => {
      if (cancelled || !client) {
        if (!cancelled) setLspStatus("offline");
        return;
      }
      lspRef.current = client;
      setLspStatus("connected");
      client.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId: language, version: ++docVersion.current, text: initial || "" },
      });
    });

    return () => {
      cancelled = true;
      (window as any).__ooDiagHandlers?.delete(uri);
      // Clear markers when leaving this file
      if (monacoRef.current && editorRef.current) {
        const model = editorRef.current.getModel();
        if (model) monacoRef.current.editor.setModelMarkers(model, "texlab", []);
      }
      if (lspRef.current) {
        lspRef.current.sendNotification("textDocument/didClose", { textDocument: { uri } });
      }
    };
   
  }, [language, filePath, project, initial]);

  const handleSave = useCallback(async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await onSave(value);
      setDirty(false);
      if (lspRef.current && filePath && project) {
        lspRef.current.sendNotification("textDocument/didSave", {
          textDocument: { uri: fileUri(project, filePath) },
        });
      }
    } finally { setSaving(false); }
  }, [dirty, saving, value, onSave, filePath, project]);

  const { hunks } = pendingDiff ? parseDiff(pendingDiff.original, pendingDiff.modified) : { hunks: [] };

  useEffect(() => {
    if (pendingDiff) {
      const { hunks: currentHunks } = parseDiff(pendingDiff.original, pendingDiff.modified);
      if (currentHunks.length === 0 && onDiscardAllDiffs) {
        onDiscardAllDiffs();
      }
    }
  }, [pendingDiff, onDiscardAllDiffs]);

  const handleAcceptHunk = useCallback((hunkId: string) => {
    if (!pendingDiff || !onAcceptDiffHunk) return;
    const currentVal = editorRef.current ? editorRef.current.getValue() : value;
    const { segments, hunks: originalHunks } = parseDiff(pendingDiff.original, pendingDiff.modified);
    const committedText = reconstruct(segments, originalHunks, hunkId, "accept");
    onAcceptDiffHunk(committedText, currentVal);
  }, [pendingDiff, onAcceptDiffHunk, value]);

  const handleRejectHunk = useCallback((hunkId: string) => {
    if (!pendingDiff || !onRejectDiffHunk) return;
    const { segments, hunks: originalHunks } = parseDiff(pendingDiff.original, pendingDiff.modified);
    const lines: string[] = [];
    for (const segment of segments) {
      if (segment.type === "unchanged") {
        lines.push(...segment.lines);
      } else {
        const hunk = originalHunks.find(h => h.id === segment.hunkId);
        if (hunk) {
          if (hunk.id === hunkId) {
            lines.push(...hunk.originalLines);
          } else {
            lines.push(...hunk.modifiedLines);
          }
        } else {
          lines.push(...segment.lines);
        }
      }
    }
    const newEditorText = lines.join("\n");
    onRejectDiffHunk(newEditorText);
  }, [pendingDiff, onRejectDiffHunk]);

  useEffect(() => {
    const editor = editorInstance;
    if (!editor || !pendingDiff) return;

    const overlayContainerId = "oo-diff-overlays";
    const editorDomNode = editor.getDomNode();
    if (!editorDomNode) return;

    let overlayContainer = (editorDomNode as Element).querySelector(`#${overlayContainerId}`) as HTMLDivElement | null;
    if (!overlayContainer) {
      overlayContainer = document.createElement("div");
      overlayContainer.id = overlayContainerId;
      overlayContainer.style.cssText = "position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:50;";
      editorDomNode.style.position = "relative";
      editorDomNode.appendChild(overlayContainer);
    }
    overlayContainer.innerHTML = "";

    const oldWidgets = activeWidgetsRef.current || [];
    oldWidgets.forEach((w) => {
      editor.removeContentWidget(w);
    });
    activeWidgetsRef.current = [];

    const oldZones = activeZonesRef.current || [];
    if (oldZones.length > 0) {
      editor.changeViewZones((accessor: any) => {
        oldZones.forEach((id) => {
          accessor.removeZone(id);
        });
      });
    }
    activeZonesRef.current = [];

    const newWidgets: any[] = [];
    const newZones: string[] = [];

    const lineHeight = editor.getOption(monacoRef.current!.editor.EditorOption.lineHeight);
    const layoutInfo = editor.getLayoutInfo();
    const contentLeft = layoutInfo.contentLeft;

    editor.changeViewZones((accessor: any) => {
      hunks.forEach((hunk) => {
        if (hunk.status !== "pending") return;

        const spacerNode = document.createElement("div");
        spacerNode.style.cssText = `background:#18181b;border-top:1px solid #27272a;border-bottom:1px solid #27272a;height:100%;box-sizing:border-box;`;

        const overlayRow = document.createElement("div");
        overlayRow.style.cssText = `
          position: absolute;
          left: ${contentLeft}px;
          right: 0;
          height: ${Math.round(lineHeight * 1.8)}px;
          display: flex;
          align-items: center;
          padding-left: 14px;
          gap: 8px;
          pointer-events: auto;
          background: #18181b;
          border-top: 1px solid #27272a;
          border-bottom: 1px solid #27272a;
          box-sizing: border-box;
          z-index: 50;
        `;

        const label = document.createElement("span");
        label.innerText = "AI Suggestion:";
        label.style.cssText = "color:#71717a;font-size:11px;font-weight:500;font-family:monospace;margin-right:4px;user-select:none;";
        overlayRow.appendChild(label);

        const acceptBtn = document.createElement("button");
        acceptBtn.innerText = "Accept";
        acceptBtn.style.cssText = `
          background:#059669;color:#fff;border:none;border-radius:4px;
          padding:2px 10px;cursor:pointer;font-size:10px;font-weight:600;
          font-family:sans-serif;line-height:1.6;letter-spacing:0.02em;
          transition:background 0.15s ease;pointer-events:auto;
        `;
        acceptBtn.onmouseenter = () => { acceptBtn.style.background = "#10b981"; };
        acceptBtn.onmouseleave = () => { acceptBtn.style.background = "#059669"; };
        acceptBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handleAcceptHunk(hunk.id); };
        overlayRow.appendChild(acceptBtn);

        const rejectBtn = document.createElement("button");
        rejectBtn.innerText = "Reject";
        rejectBtn.style.cssText = `
          background:#be123c;color:#fff;border:none;border-radius:4px;
          padding:2px 10px;cursor:pointer;font-size:10px;font-weight:600;
          font-family:sans-serif;line-height:1.6;letter-spacing:0.02em;
          transition:background 0.15s ease;pointer-events:auto;margin-left:4px;
        `;
        rejectBtn.onmouseenter = () => { rejectBtn.style.background = "#e11d48"; };
        rejectBtn.onmouseleave = () => { rejectBtn.style.background = "#be123c"; };
        rejectBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          handleRejectHunk(hunk.id);
        };
        overlayRow.appendChild(rejectBtn);
        overlayContainer!.appendChild(overlayRow);

        const zoneId = accessor.addZone({
          afterLineNumber: Math.max(0, hunk.line - 1),
          heightInLines: 1.8,
          domNode: spacerNode,
          onDomNodeTop: (top: number) => {
            overlayRow.style.top = `${top}px`;
          },
        });
        newZones.push(zoneId);
      });
    });

    activeWidgetsRef.current = newWidgets;
    activeZonesRef.current = newZones;

    return () => {
      if (overlayContainer) overlayContainer.innerHTML = "";
      if (newZones.length > 0) {
        editor.changeViewZones((accessor: any) => {
          newZones.forEach((id) => {
            accessor.removeZone(id);
          });
        });
      }
    };
  }, [editorInstance, pendingDiff, hunks, handleAcceptHunk, handleRejectHunk]);

  const handleAcceptAll = useCallback(() => {
    if (onAcceptAllDiffs && editorRef.current) {
      onAcceptAllDiffs(editorRef.current.getValue());
    }
  }, [onAcceptAllDiffs]);

  const handleDiscardAll = useCallback(() => {
    if (onDiscardAllDiffs) {
      onDiscardAllDiffs();
    }
  }, [onDiscardAllDiffs]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); handleSave(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [handleSave]);

  const hunksRef = useRef(hunks);
  useEffect(() => { hunksRef.current = hunks; }, [hunks]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      (window as any).__ooActiveAcceptHunk = handleAcceptHunk;
      (window as any).__ooActiveRejectHunk = handleRejectHunk;
    }
    return () => {
      if (typeof window !== "undefined") {
        (window as any).__ooActiveAcceptHunk = null;
        (window as any).__ooActiveRejectHunk = null;
      }
    };
  }, [handleAcceptHunk, handleRejectHunk]);

  const handleEditorMount = useCallback((editor: any, monaco: any) => {
    monacoRef.current = monaco;
    const isDiff = !!editor.getModifiedEditor;
    const actualEditor = isDiff ? editor.getModifiedEditor() : editor;
    editorRef.current = actualEditor;
    setEditorInstance(actualEditor);

    const isMobileDevice = typeof window !== "undefined" && (window.innerWidth <= 768 || navigator.maxTouchPoints > 0);
    actualEditor.updateOptions({
      codeLens: true,
      dragAndDrop: false,
      selectOnLineNumbers: true,
      selectionHighlight: true,
      fontSize: isMobileDevice ? 13.5 : 14,
      lineHeight: isMobileDevice ? 21 : 24,
      padding: isMobileDevice ? { top: 10, bottom: 10 } : { top: 16, bottom: 16 },
      glyphMargin: !isMobileDevice,
      folding: !isMobileDevice,
      lineNumbersMinChars: isMobileDevice ? 3 : 4,
      quickSuggestions: isMobileDevice ? false : { other: true, comments: false, strings: false },
    });
    if (editor.getOriginalEditor) {
      editor.getOriginalEditor().updateOptions({
        codeLens: true,
        dragAndDrop: false,
        selectOnLineNumbers: true,
        fontSize: isMobileDevice ? 13.5 : 14,
        lineHeight: isMobileDevice ? 21 : 24,
      });
    }

    const editorDomNode = actualEditor.getDomNode();
    if (editorDomNode) {
      let touchPressTimer: any = null;
      let touchCoordinates: { x: number; y: number } | null = null;

      const handleTouchStart = (event: TouchEvent) => {
        if (event.touches.length !== 1) return;
        const touchPoint = event.touches[0];
        touchCoordinates = { x: touchPoint.clientX, y: touchPoint.clientY };
        touchPressTimer = setTimeout(() => {
          if (!touchCoordinates) return;
          const hitTarget = actualEditor.getTargetAtClientPoint(touchCoordinates.x, touchCoordinates.y);
          if (hitTarget && hitTarget.position) {
            const targetWord = actualEditor.getModel()?.getWordAtPosition(hitTarget.position);
            if (targetWord) {
              actualEditor.setSelection({
                startLineNumber: hitTarget.position.lineNumber,
                startColumn: targetWord.startColumn,
                endLineNumber: hitTarget.position.lineNumber,
                endColumn: targetWord.endColumn,
              });
              actualEditor.focus();
            }
          }
        }, 380);
      };

      const handleTouchMove = (event: TouchEvent) => {
        if (!touchCoordinates || event.touches.length !== 1) return;
        const touchPoint = event.touches[0];
        if (Math.hypot(touchPoint.clientX - touchCoordinates.x, touchPoint.clientY - touchCoordinates.y) > 10) {
          clearTimeout(touchPressTimer);
          touchPressTimer = null;
        }
      };

      const handleTouchEnd = () => {
        clearTimeout(touchPressTimer);
        touchPressTimer = null;
        touchCoordinates = null;
      };

      const handlePasteImage = async (event: ClipboardEvent) => {
        const items = event.clipboardData?.items;
        const activeProj = projectRef.current;
        if (!items || !activeProj) return;
        const imageItem = Array.from(items).find((it) => it.type.startsWith("image/"));
        if (!imageItem) return;
        const blob = imageItem.getAsFile();
        if (!blob) return;

        event.preventDefault();
        event.stopPropagation();

        const ext = imageItem.type.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
        const fileName = `pasted-${Date.now()}.${ext}`;
        const relTarget = `images/${fileName}`;
        setPasteNotice(`Uploading ${fileName}…`);

        try {
          const form = new FormData();
          form.append("targetDir", "images");
          form.append("files", new File([blob], fileName, { type: imageItem.type }));

          const res = await fetch(`/api/projects/${encodeURIComponent(activeProj)}/upload`, {
            method: "POST",
            body: form,
          });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            throw new Error(data.error || "Upload failed");
          }

          const selection = actualEditor.getSelection();
          const snippet = `\n\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.85\\linewidth]{${relTarget}}\n  \\caption{Figure}\n\\end{figure}\n`;
          if (selection) {
            actualEditor.executeEdits("clipboard-image-paste", [{
              range: selection,
              text: snippet,
              forceMoveMarkers: true,
            }]);
            const updatedVal = actualEditor.getValue();
            setValue(updatedVal);
            setDirty(true);
            onContentChangeRef.current?.(updatedVal);
          }
          onAssetUploadedRef.current?.(relTarget);
          setPasteNotice(`Inserted ${relTarget}`);
          setTimeout(() => setPasteNotice(null), 2600);
        } catch (err: any) {
          setPasteNotice(`Paste failed: ${err.message}`);
          setTimeout(() => setPasteNotice(null), 3200);
        }
      };

      editorDomNode.addEventListener("touchstart", handleTouchStart, { passive: true });
      editorDomNode.addEventListener("touchmove", handleTouchMove, { passive: true });
      editorDomNode.addEventListener("touchend", handleTouchEnd, { passive: true });
      editorDomNode.addEventListener("touchcancel", handleTouchEnd, { passive: true });
      editorDomNode.addEventListener("paste", handlePasteImage as any, true);

      actualEditor.onDidDispose(() => {
        editorDomNode.removeEventListener("touchstart", handleTouchStart);
        editorDomNode.removeEventListener("touchmove", handleTouchMove);
        editorDomNode.removeEventListener("touchend", handleTouchEnd);
        editorDomNode.removeEventListener("touchcancel", handleTouchEnd);
        editorDomNode.removeEventListener("paste", handlePasteImage as any, true);
      });
    }

    registerLatex(monaco);
    registerBibtex(monaco);
    defineThemes(monaco);

    registerProvidersOnce(
      monaco,
      () => actualEditor.getModel(),
      () => lspRef.current,
    );

    if (typeof window !== "undefined" && !(window as any).__ooCommandsRegistered) {
      (window as any).__ooCommandsRegistered = true;
      monaco.editor.registerCommand(ACCEPT_COMMAND_ID, (accessor: any, hunkId: string) => {
        (window as any).__ooActiveAcceptHunk?.(hunkId);
      });
      monaco.editor.registerCommand(REJECT_COMMAND_ID, (accessor: any, hunkId: string) => {
        (window as any).__ooActiveRejectHunk?.(hunkId);
      });
    }

    actualEditor.onDidChangeModelContent((e: any) => {
      const newVal = actualEditor.getValue();
      setValue(newVal);
      setDirty(newVal !== (pendingDiffRef.current ? pendingDiffRef.current.original : initialRef.current));
      onContentChangeRef.current?.(newVal);

      if (lspRef.current && filePathRef.current && projectRef.current) {
        lspRef.current.sendNotification("textDocument/didChange", {
          textDocument: { uri: fileUri(projectRef.current, filePathRef.current), version: ++docVersion.current },
          contentChanges: [{ text: newVal }],
        });
      }

      const last = e.changes?.[e.changes.length - 1];
      if (last?.text === "\\" || last?.text === "{") {
        setTimeout(() => actualEditor.trigger("latex", "editor.action.triggerSuggest", {}), 50);
      }
      const pos = actualEditor.getPosition();
      if (pos) {
        setActiveMath(extractMathAtCursor(newVal, pos.lineNumber, pos.column));
      }
    });

    actualEditor.onDidChangeCursorPosition((ev: any) => {
      const pos = ev?.position;
      if (!pos) return;
      setActiveMath(extractMathAtCursor(actualEditor.getValue(), pos.lineNumber, pos.column));
    });

    const applyTheme = () => monaco.editor.setTheme(getMonacoTheme());
    applyTheme();
    const obs = new MutationObserver(applyTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    themeObsRef.current = obs;
    actualEditor.onDidDispose(() => obs.disconnect());
  }, []);

  const insertSnippetAtCursor = useCallback((textToInsert: string) => {
    const ed = editorRef.current;
    if (!ed) return;
    const sel = ed.getSelection();
    if (!sel) return;
    ed.executeEdits("latex-toolbar", [{ range: sel, text: textToInsert, forceMoveMarkers: true }]);
    const updated = ed.getValue();
    setValue(updated);
    setDirty(true);
    onContentChangeRef.current?.(updated);
    ed.focus();
  }, []);

  const wrapSelectionWith = useCallback((before: string, after: string, placeholder = "text") => {
    const ed = editorRef.current;
    if (!ed) return;
    const sel = ed.getSelection();
    const model = ed.getModel();
    if (!sel || !model) return;
    const selected = model.getValueInRange(sel);
    const wrapped = `${before}${selected || placeholder}${after}`;
    ed.executeEdits("latex-toolbar-wrap", [{ range: sel, text: wrapped, forceMoveMarkers: true }]);
    const updated = ed.getValue();
    setValue(updated);
    setDirty(true);
    onContentChangeRef.current?.(updated);
    ed.focus();
  }, []);

  // ── Render ────────────────────────────────────────────────────────────────
  const lspDot =
    lspStatus === "connected"  ? <span title="TexLab diagnostics active" style={{ color: "var(--ink-success)", fontSize: 13 }}>● LSP</span>
  : lspStatus === "connecting" ? <span title="Connecting to TexLab…"     style={{ color: "var(--lamp)",        fontSize: 13 }}>◌ LSP</span>
  : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {pendingDiff && hunks.length > 0 && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-amber-950/20 border-b border-amber-800/20 text-xs text-amber-200">
          <div className="flex items-center gap-1.5">
            <span>AI Edits Review ({hunks.filter(h => h.status === "pending").length} pending changes)</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              className="bg-emerald-600 hover:bg-emerald-500 text-white px-2 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer"
              onClick={handleAcceptAll}
            >
              Accept All
            </button>
            <button
              className="bg-rose-600 hover:bg-rose-500 text-white px-2 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer"
              onClick={handleDiscardAll}
            >
              Reject All
            </button>
          </div>
        </div>
      )}

      <div className="editor-toolbar" style={{ height: 36 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, overflow: "hidden" }}>
          {filename && (
            <span
              title={filename}
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "0.8125rem",
                color: "var(--quill-secondary)",
                maxWidth: "350px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {filename}
            </span>
          )}
          {language !== "plaintext" && (
            <span style={{ fontSize: "0.75rem", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--quill-muted)", flexShrink: 0 }}>
              {language}
            </span>
          )}
          {(language === "latex" || language === "bibtex") && lspDot}
          {dirty && <span className="chip chip-warn" style={{ fontSize: "0.75rem", flexShrink: 0 }}>unsaved</span>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, position: "relative" }}>
          {pasteNotice && (
            <span style={{ fontSize: "0.72rem", color: pasteNotice.startsWith("Paste failed") ? "var(--ink-danger)" : "var(--ink-success)" }}>
              {pasteNotice}
            </span>
          )}
          {language === "latex" && (
            <div style={{ display: "flex", alignItems: "center", gap: 2, position: "relative" }}>
              <button type="button" className="btn-sm" title="Bold (\\textbf{})" style={{ padding: "2px 6px", fontWeight: 700, fontSize: "0.72rem" }} onClick={() => wrapSelectionWith("\\textbf{", "}", "bold")}>B</button>
              <button type="button" className="btn-sm" title="Italic (\\textit{})" style={{ padding: "2px 6px", fontStyle: "italic", fontSize: "0.72rem" }} onClick={() => wrapSelectionWith("\\textit{", "}", "italic")}>I</button>
              <button type="button" className="btn-sm" title="Inline Math ($...$)" style={{ padding: "2px 6px", fontSize: "0.72rem" }} onClick={() => wrapSelectionWith("$", "$", "x")}>$x$</button>
              <button type="button" className="btn-sm" title="Section heading" style={{ padding: "2px 6px", fontSize: "0.72rem" }} onClick={() => wrapSelectionWith("\\section{", "}", "Section")}>§</button>
              <button type="button" className="btn-sm" title="Insert / Import Table (CSV, Markdown)" style={{ padding: "2px 6px", fontSize: "0.72rem" }} onClick={() => setTableModalOpen(true)}>⊞</button>
              <button type="button" className={`btn-sm ${symbolsOpen ? "btn-primary" : ""}`} title="Symbol Palette" style={{ padding: "2px 6px", fontSize: "0.72rem" }} onClick={() => { setSymbolsOpen((v) => !v); setPrefsOpen(false); }}>Ω</button>
              {symbolsOpen && (
                <SymbolPalettePopover
                  onInsert={(tex) => {
                    insertSnippetAtCursor(tex);
                    setSymbolsOpen(false);
                  }}
                  onClose={() => setSymbolsOpen(false)}
                />
              )}
              <button
                type="button"
                className={`btn-sm ${prefs.spellcheck ? "btn-primary" : ""}`}
                title={prefs.spellcheck ? `Spellcheck ON (${spellCount} hints)` : "Spellcheck OFF"}
                style={{ padding: "2px 6px", fontSize: "0.7rem" }}
                onClick={() => updatePrefs({ spellcheck: !prefs.spellcheck })}
              >
                ABC✓{prefs.spellcheck && spellCount > 0 ? ` ${spellCount}` : ""}
              </button>
            </div>
          )}
          <button
            type="button"
            className={`btn-sm ${prefsOpen ? "btn-primary" : ""}`}
            title="Editor preferences (font, wrap, line numbers, math preview)"
            style={{ padding: "2px 6px", fontSize: "0.72rem" }}
            onClick={() => { setPrefsOpen((v) => !v); setSymbolsOpen(false); }}
          >
            ⚙
          </button>
          {prefsOpen && (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 4px)",
                right: 0,
                zIndex: 70,
                width: 240,
                background: "var(--surface-panel, #161b22)",
                border: "1px solid var(--border-subtle, #30363d)",
                borderRadius: 8,
                padding: 10,
                boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
                fontSize: "0.76rem",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 700, color: "var(--quill-primary)" }}>Editor Preferences</span>
                <button type="button" className="btn-sm" style={{ padding: "1px 5px", fontSize: "0.7rem" }} onClick={() => setPrefsOpen(false)}>✕</button>
              </div>
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Font size ({prefs.fontSize}px)</span>
                <input type="range" min={12} max={18} value={prefs.fontSize} onChange={(e) => updatePrefs({ fontSize: Number(e.target.value) })} style={{ width: 90 }} />
              </label>
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Word wrap</span>
                <input type="checkbox" checked={prefs.wordWrap === "on"} onChange={(e) => updatePrefs({ wordWrap: e.target.checked ? "on" : "off" })} />
              </label>
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Relative lines</span>
                <input type="checkbox" checked={prefs.lineNumbers === "relative"} onChange={(e) => updatePrefs({ lineNumbers: e.target.checked ? "relative" : "on" })} />
              </label>
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Minimap</span>
                <input type="checkbox" checked={prefs.minimap} onChange={(e) => updatePrefs({ minimap: e.target.checked })} />
              </label>
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Live math preview</span>
                <input type="checkbox" checked={prefs.mathPreview} onChange={(e) => updatePrefs({ mathPreview: e.target.checked })} />
              </label>
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Tab size</span>
                <select value={prefs.tabSize} onChange={(e) => updatePrefs({ tabSize: Number(e.target.value) })} style={{ background: "var(--surface-input, #0d1117)", color: "var(--quill)", border: "1px solid var(--border-subtle)", borderRadius: 4, padding: "1px 4px" }}>
                  <option value={2}>2</option>
                  <option value={4}>4</option>
                </select>
              </label>
            </div>
          )}
          {onForwardSync && language === "latex" && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => onForwardSync(editorRef.current?.getPosition()?.lineNumber || 1)}
              title="Forward SyncTeX: jump from cursor line to PDF location"
              style={{ fontSize: "0.72rem", padding: "2px 8px" }}
            >
              ⌖ To PDF
            </button>
          )}
          <span className="editor-shortcut-hint" style={{ fontSize: "0.75rem", color: "var(--quill-muted)", fontFamily: "var(--font-mono)" }}>⌘S</span>
          <button
            className={`btn-sm ${dirty ? "btn-primary" : ""}`}
            onClick={handleSave}
            disabled={!dirty || saving}
            style={{ opacity: !dirty ? 0.5 : 1 }}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>

      <div className="mobile-editor-actions">
        <button
          className="mobile-action-btn"
          onClick={() => editorRef.current?.trigger("touchToolbar", "undo", null)}
          title="Undo"
        >
          ↶ Undo
        </button>
        <button
          className="mobile-action-btn"
          onClick={() => editorRef.current?.trigger("touchToolbar", "redo", null)}
          title="Redo"
        >
          ↷ Redo
        </button>
        <button
          className="mobile-action-btn"
          onClick={() => {
            const model = editorRef.current?.getModel();
            if (model && editorRef.current) {
              editorRef.current.setSelection(model.getFullModelRange());
              editorRef.current.focus();
            }
          }}
          title="Select All"
        >
          ⬚ Select All
        </button>
        <button
          className="mobile-action-btn"
          onClick={() => {
            const model = editorRef.current?.getModel();
            const selection = editorRef.current?.getSelection();
            const textToCopy = (selection && !selection.isEmpty())
              ? model?.getValueInRange(selection)
              : model?.getValue();
            if (textToCopy) {
              navigator.clipboard.writeText(textToCopy);
            }
          }}
          title="Copy"
        >
          📋 Copy
        </button>
        <button
          className="mobile-action-btn"
          onClick={() => {
            navigator.clipboard.readText().then((clipText) => {
              if (!clipText || !editorRef.current) return;
              const selection = editorRef.current.getSelection();
              if (selection) {
                editorRef.current.executeEdits("mobilePaste", [
                  { range: selection, text: clipText, forceMoveMarkers: true }
                ]);
              }
            }).catch(() => {});
          }}
          title="Paste"
        >
          📥 Paste
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        {pendingDiff ? (
          <DiffEditor
            height="100%"
            language={language}
            original={pendingDiff.original}
            modified={value}
            onMount={handleEditorMount}
            theme="oo-dark"
            options={{
              minimap: { enabled: false },
              fontSize: 14,
              fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
              fontLigatures: true,
              lineHeight: 24,
              padding: { top: 16, bottom: 16 },
              renderSideBySide: false,
              smoothScrolling: true,
              wordWrap: "on",
              codeLens: true,
              dragAndDrop: false,
              selectOnLineNumbers: true,
            }}
          />
        ) : (
          <EditorMono
            height="100%"
            language={language}
            value={value}
            onMount={handleEditorMount}
            theme="oo-dark"
            options={{
              minimap:                    { enabled: false },
              fontSize:                   14,
              fontFamily:                 "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
              fontLigatures:              true,
              lineHeight:                 24,
              padding:                    { top: 16, bottom: 16 },
              renderLineHighlight:        "gutter",
              scrollBeyondLastLine:       false,
              wordWrap:                   "on",
              wrappingIndent:             "same",
              smoothScrolling:            true,
              cursorBlinking:             "smooth",
              cursorSmoothCaretAnimation: "on",
              tabSize:                    2,
              renderWhitespace:           "none",
              overviewRulerLanes:         1,
              guides:                     { bracketPairs: true, indentation: true },
              suggestOnTriggerCharacters: true,
              quickSuggestions:           { other: true, comments: false, strings: false },
              acceptSuggestionOnEnter:    "on",
              snippetSuggestions:         "top",
              codeLens:                   true,
              dragAndDrop:                false,
              selectOnLineNumbers:        true,
              suggest: {
                showSnippets:    true,
                filterGraceful:  true,
                localityBonus:   true,
                showWords:       true,
              },
            }}
          />
        )}
      </div>

      {prefs.mathPreview && language === "latex" && <MathPreviewStrip formula={activeMath} />}

      {tableModalOpen && (
        <TableImporterModal
          onInsert={insertSnippetAtCursor}
          onClose={() => setTableModalOpen(false)}
        />
      )}
    </div>
  );
}
