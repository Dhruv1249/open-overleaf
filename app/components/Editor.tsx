"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import EditorMono, { DiffEditor } from "@monaco-editor/react";
import { diffLines } from "diff";
import { LATEX_COMMANDS, ENVIRONMENTS, PACKAGES, DOCUMENT_CLASSES, type LatexCompletion } from "../lib/latex-completions";
import { parseDocumentCommands, buildInsertText, type ParsedCommand } from "../lib/latex-doc-parser";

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

  // ── LaTeX command & environment completions ───────────────────────────────
  monaco.languages.registerCompletionItemProvider("latex", {
    triggerCharacters: ["\\", "{"],
    provideCompletionItems: (model: any, position: any) => {
      const lineText  = model.getLineContent(position.lineNumber);
      const textToCursor = lineText.slice(0, position.column - 1);

      // ── Context: inside \begin{...} or \end{...} → show environments ────
      const envCtx = textToCursor.match(/\\(?:begin|end)\{([^}]*)$/);
      if (envCtx) {
        const typed = envCtx[1].toLowerCase();
        // Parse document for custom environments too
        const docEnvs = parseDocumentCommands(model.getValue())
          .filter((c: ParsedCommand) => c.isEnv)
          .map((c: ParsedCommand) => c.name);
        const allEnvs = [...new Set([...ENVIRONMENTS.map((e: { name: string }) => e.name), ...docEnvs])];
        const matchedEnvs = allEnvs.filter(e => e.toLowerCase().startsWith(typed));
        const wordInfo = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: wordInfo.startColumn, endColumn: wordInfo.endColumn,
        };
        return {
          suggestions: matchedEnvs.map((name) => {
            const envDef = ENVIRONMENTS.find((e: { name: string }) => e.name === name);
            const isDocEnv = docEnvs.includes(name) && !ENVIRONMENTS.find((e: { name: string }) => e.name === name);
            const bodySnip = envDef?.insertBody ?? "  $0";
            // Snippet: environment name expanded with body template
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
              sortText: isDocEnv ? `0${name}` : `1${name}`,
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
          .filter((p: string) => p.toLowerCase().startsWith(typed))
          .map((p: string) => ({
              label: p, filterText: p, insertText: p,
              kind: CIK.Module, detail: "package",
              range, sortText: p,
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
          .filter((c: string) => c.toLowerCase().startsWith(typed))
          .map((c: string) => ({
              label: c, filterText: c, insertText: c,
              kind: CIK.Class, detail: "document class",
              range, sortText: c,
            })),
        };
      }

      // ── Context: command after \ ─────────────────────────────────────────
      // Only trigger when the char just before the typed word is `\`
      const wordInfo = model.getWordUntilPosition(position);
      const wordStart = wordInfo.startColumn; // 1-indexed
      const charBeforeWord = lineText[wordStart - 2]; // 0-indexed char before word
      if (charBeforeWord !== "\\" && wordInfo.word === "") return { suggestions: [] };

      const prefix = wordInfo.word.toLowerCase();
      const range = {
        startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: wordInfo.startColumn, endColumn: wordInfo.endColumn,
      };

      // Parse user-defined commands from this document
      const docCmds = parseDocumentCommands(model.getValue()).filter((c: ParsedCommand) => !c.isEnv);

      // Build user-command suggestions (show first)
      const userSuggestions = docCmds
        .filter((c: ParsedCommand) => c.name.toLowerCase().startsWith(prefix))
        .map((c: ParsedCommand) => ({
          label:           `\\${c.name}`,
          filterText:      c.name,
          kind:            CIK.Function,
          detail:          `user-defined (${c.argCount} arg${c.argCount !== 1 ? "s" : ""})`,
          insertText:      buildInsertText(c.name, c.argCount),
          insertTextRules: c.argCount > 0 ? CITR : 0,
          range,
          sortText:        `0${c.name}`,  // sort user commands first
        }));

      // Build curated command suggestions
      const curatedSuggestions = LATEX_COMMANDS
        .filter((cmd: LatexCompletion) => cmd.filterText.toLowerCase().startsWith(prefix))
        .map((cmd: LatexCompletion, i: number) => ({
          label:           cmd.label,
          filterText:      cmd.filterText,
          kind:            kindMap[cmd.kind] ?? CIK.Function,
          detail:          cmd.detail,
          documentation:   cmd.documentation ? { value: cmd.documentation, isTrusted: true } : undefined,
          insertText:      cmd.insertText,
          insertTextRules: cmd.insertText.includes("$") ? CITR : 0,
          range,
          sortText:        cmd.sortText ?? `1${cmd.filterText}${String(i).padStart(4, "0")}`,
        }));

      return { suggestions: [...userSuggestions, ...curatedSuggestions] };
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
      if (last?.text === "\\") {
        setTimeout(() => actualEditor.trigger("latex", "editor.action.triggerSuggest", {}), 50);
      }
    });

    const applyTheme = () => monaco.editor.setTheme(getMonacoTheme());
    applyTheme();
    const obs = new MutationObserver(applyTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    themeObsRef.current = obs;
    actualEditor.onDidDispose(() => obs.disconnect());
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
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {pasteNotice && (
            <span style={{ fontSize: "0.72rem", color: pasteNotice.startsWith("Paste failed") ? "var(--ink-danger)" : "var(--ink-success)" }}>
              {pasteNotice}
            </span>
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
                filterGraceful:  false,
                localityBonus:   true,
                showWords:       false,
              },
            }}
          />
        )}
      </div>
    </div>
  );
}
