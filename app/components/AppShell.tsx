"use client";

import React, { useState, useCallback, useRef, useEffect } from "react";
import ThemeToggle from "./ThemeToggle";
import UserStatus from "./UserStatus";
import ProjectsList from "./ProjectsList";
import ProjectTree from "./ProjectTree";
import Editor, { parseDiff } from "./Editor";
import VersionHistory from "./VersionHistory";
import CopilotDrawer from "./CopilotDrawer";
import PdfJsViewer, { type SynctexHighlightBox } from "./PdfJsViewer";
import MermaidViewer from "./MermaidViewer";
import OutlineSearchPanel from "./OutlineSearchPanel";
import ProjectHistoryModal from "./ProjectHistoryModal";
import BinaryFileViewer, { isImageFile, isPdfFile } from "./BinaryFileViewer";

function isMermaidFile(path?: string | null): boolean {
  return Boolean(path && /\.(mmd|mermaid)$/i.test(path));
}

// ── Google Drive icon (coloured SVG) ─────────────────────────────────────────────────────
function DriveIcon({ color, size = 14 }: { color?: string; size?: number }) {
  // Official Drive brand colours unless overridden
  return (
    <svg width={size} height={size} viewBox="0 0 87.3 78" xmlns="http://www.w3.org/2000/svg" style={{ flexShrink: 0 }}>
      <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3L28.35 53H0c0 1.55.4 3.1 1.2 4.5z" fill={color ?? "#0066da"}/>
      <path d="M43.65 25 29.55 0c-1.35.8-2.5 1.9-3.3 3.3l-25.05 43.4A9.06 9.06 0 0 0 0 51h28.35z" fill={color ?? "#00ac47"}/>
      <path d="M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5H59l6.4 11.65z" fill={color ?? "#ea4335"}/>
      <path d="M43.65 25 57.75 0H29.55z" fill={color ?? "#00832d"}/>
      <path d="M87.3 51H59L43.65 25 29.55 53H87.3c0-1.55-.4-3.1-1.2-4.5z" fill={color ?? "#2684fc"}/>
      <path d="m59 53-14.95 26H86c.8-1.4 1.2-2.95 1.2-4.5L59 53z" fill={color ?? "#ffba00"}/>
    </svg>
  );
}

// ── Drag handle between panels ────────────────────────────────────────────────
function DragHandle({ onDrag }: { onDrag: (dx: number) => void }) {
  const [active, setActive] = useState(false);
  const lastX = useRef(0);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    lastX.current = e.clientX;
    setActive(true);

    // ── Transparent overlay: sits above iframes so mouse events stay in main document ──
    const overlay = document.createElement("div");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:99999;cursor:col-resize;background:transparent;";
    document.body.appendChild(overlay);
    document.body.style.userSelect = "none";

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - lastX.current;
      lastX.current = ev.clientX;
      onDrag(dx);
    };
    const onUp = () => {
      setActive(false);
      overlay.remove();
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup",   onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup",   onUp);
  }, [onDrag]);

  return (
    <div
      className={`drag-handle${active ? " drag-active" : ""}`}
      onMouseDown={onMouseDown}
    />
  );
}

function DragHandleRow({ onDrag }: { onDrag: (dy: number) => void }) {
  const [active, setActive] = useState(false);
  const lastY = useRef(0);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    lastY.current = e.clientY;
    setActive(true);

    const overlay = document.createElement("div");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:99999;cursor:row-resize;background:transparent;";
    document.body.appendChild(overlay);
    document.body.style.userSelect = "none";

    const onMove = (ev: MouseEvent) => {
      const dy = ev.clientY - lastY.current;
      lastY.current = ev.clientY;
      onDrag(dy);
    };
    const onUp = () => {
      setActive(false);
      overlay.remove();
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [onDrag]);

  return (
    <div
      className={`drag-handle-h${active ? " drag-active" : ""}`}
      onMouseDown={onMouseDown}
    />
  );
}

function clamp(v: number, min: number, max: number) { return Math.max(min, Math.min(max, v)); }

type SaveState         = "idle" | "saving" | "saved" | "error";
type SettingsSaveState = "idle" | "saving" | "saved" | "error";
type CompileState      = "idle" | "syncing" | "compiling" | "success" | "error";
type CompileMode       = "manual" | "debounced" | "live" | "interval";
type Engine            = "auto" | "xelatex" | "pdflatex" | "lualatex" | "latexmk";

interface DiagnosticEntry {
  file?: string;
  line?: number;
  type?: string;
  message: string;
  detail?: string;
}

interface OutputArtifact {
  path: string;
  name: string;
  sizeBytes: number;
  mtimeMs: number;
}

const RAIL_KEY      = "oo-rail-width";
const PREVIEW_KEY   = "oo-preview-width";
const SETTINGS_KEY  = "oo-compiler-settings";
const COPILOT_KEY   = "oo-copilot-height";

const DEFAULT_SETTINGS = {
  engine:              "auto"       as Engine,
  mode:                "debounced"  as CompileMode,
  intervalSeconds:     30,
  autoSaveSeconds:     3,
  compileTarget:       "root"       as "current" | "root",
  rootFile:            null         as string | null,
  rootManuallyCleared: false,
  shellEscape:         false,
  haltOnError:         false,
  draftMode:           false,
};


// ── PDF Preview panel ─────────────────────────────────────────────────────────
function PdfPanel({
  project,
  mainFile,
  pdfKey,
  compileState,
  compileLog,
  resolvedEngine,
  diagnostics,
  errorCount,
  warningCount,
  onManualCompile,
  onStopCompile,
  onClearCache,
  onDownload,
  onJumpToLocation,
  highlightBox,
  onInverseSynctex,
  onShareProject,
  onRunAudit,
  texFiles = [],
  width,
  settings,
  settingsSaveState,
  onSettingsChange,
  isVisibleOnTablet,
}: {
  project: string | null;
  mainFile: string | null;
  pdfKey: number;
  compileState: CompileState;
  compileLog: string;
  resolvedEngine: string | null;
  diagnostics: { errors: DiagnosticEntry[]; warnings: DiagnosticEntry[] };
  errorCount: number;
  warningCount: number;
  onManualCompile: (cleanFirst?: boolean) => void;
  onStopCompile: () => void;
  onClearCache: () => void;
  onDownload: () => void;
  onJumpToLocation: (file: string | undefined, line: number | undefined) => void;
  highlightBox?: SynctexHighlightBox | null;
  onInverseSynctex?: (page: number, x: number, y: number) => void;
  onShareProject?: () => void;
  onRunAudit?: () => void;
  texFiles?: string[];
  width: number;
  settings: typeof DEFAULT_SETTINGS;
  settingsSaveState: SettingsSaveState;
  onSettingsChange: (s: typeof DEFAULT_SETTINGS, immediate?: boolean) => void;
  isVisibleOnTablet?: boolean;
}) {
  const relMf = mainFile ? ((project && mainFile.startsWith(`${project}/`)) ? mainFile.slice(project.length + 1) : mainFile) : null;
  const targetFile = (settings.compileTarget === "root" && settings.rootFile) ? settings.rootFile : relMf;

  const pdfRawUrl = project && targetFile && pdfKey > 0
    ? `/api/projects/${encodeURIComponent(project)}/pdf?mainFile=${encodeURIComponent(targetFile)}&t=${pdfKey}`
    : null;

  const pdfSrc = pdfRawUrl
    ? `${pdfRawUrl}#view=FitH&pagemode=none&navpanes=0`
    : null;

  const spinning = compileState === "syncing" || compileState === "compiling";

  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [darkModePdf, setDarkModePdf] = React.useState(false);
  const [pdfViewerMode, setPdfViewerMode] = React.useState<"pdfjs" | "native">("pdfjs");

  React.useEffect(() => {
    try {
      const saved = localStorage.getItem("overleaf-pdf-viewer-mode");
      if (saved === "native" || saved === "pdfjs") {
        setPdfViewerMode(saved);
      }
    } catch {}
    const check = () => {
      setSettingsOpen(window.innerWidth > 768);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  const handleSelectPdfViewer = React.useCallback((mode: "pdfjs" | "native") => {
    setPdfViewerMode(mode);
    try {
      localStorage.setItem("overleaf-pdf-viewer-mode", mode);
    } catch {}
  }, []);

  React.useEffect(() => {
    if (highlightBox?.nonce) {
      setPdfViewerMode("pdfjs");
    }
  }, [highlightBox?.nonce]);

  const [driveConnected, setDriveConnected] = React.useState(false);
  const [driveSyncing,   setDriveSyncing]   = React.useState(false);
  const [driveLink,      setDriveLink]      = React.useState<string | null>(null);
  const [drivePath,      setDrivePath]      = React.useState<string | null>(null);
  const [driveError,     setDriveError]     = React.useState<string | null>(null);
  const [lastSynced,     setLastSynced]     = React.useState<Date | null>(null);
  const [copiedError,    setCopiedError]    = React.useState(false);
  const [copiedWarning,  setCopiedWarning]  = React.useState(false);
  const [compileMenuOpen, setCompileMenuOpen] = React.useState(false);
  const [logsDrawerOpen,  setLogsDrawerOpen]  = React.useState(false);
  const [logsTab,         setLogsTab]         = React.useState<"issues" | "raw" | "outputs">("issues");
  const [logSearch,       setLogSearch]       = React.useState("");
  const [outputFiles,     setOutputFiles]     = React.useState<OutputArtifact[]>([]);
  const [wordCountResult, setWordCountResult] = React.useState<any>(null);
  const [wordCountLoading, setWordCountLoading] = React.useState(false);

  const loadOutputFiles = React.useCallback(async () => {
    if (!project) return;
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(project)}/output-files`);
      const d = await r.json();
      if (d.ok) setOutputFiles(d.files || []);
    } catch {}
  }, [project]);

  React.useEffect(() => {
    if (logsDrawerOpen && logsTab === "outputs") {
      loadOutputFiles();
    }
  }, [logsDrawerOpen, logsTab, pdfKey, loadOutputFiles]);

  React.useEffect(() => {
    if (compileState === "error") {
      setLogsDrawerOpen(true);
      setLogsTab(diagnostics.errors.length > 0 ? "issues" : "raw");
    }
  }, [compileState, diagnostics.errors.length]);

  const runWordCount = React.useCallback(async () => {
    if (!project || wordCountLoading) return;
    setWordCountLoading(true);
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(project)}/wordcount`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mainFile: targetFile || "main.tex" }),
      });
      const d = await r.json();
      setWordCountResult(d);
    } catch (e: any) {
      setWordCountResult({ ok: false, error: e.message });
    } finally {
      setWordCountLoading(false);
    }
  }, [project, targetFile, wordCountLoading]);

  React.useEffect(() => {
    fetch("/api/auth/google/status")
      .then(r => r.json())
      .then(d => setDriveConnected(d.connected === true))
      .catch(() => {});
  }, []);

  const connectDrive = React.useCallback(() => {
    const popup = window.open("/api/auth/google", "google-drive-auth",
      "width=500,height=620,left=200,top=100,resizable=yes,scrollbars=yes");
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "google-auth") {
        window.removeEventListener("message", onMsg);
        if (e.data.status === "success") setDriveConnected(true);
        popup?.close();
      }
    };
    window.addEventListener("message", onMsg);
  }, []);

  const syncToDrive = React.useCallback(async () => {
    if (!project || !mainFile || driveSyncing) return;
    setDriveSyncing(true);
    setDriveError(null);
    try {
      const res  = await fetch("/api/drive/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, mainFile }),
      });
      const data = await res.json();
      if (data.ok) {
        setDriveLink(data.webViewLink);
        setDrivePath(data.drivePath ?? null);
        setLastSynced(new Date());
      } else {
        setDriveError(data.error ?? "Sync failed");
      }
    } catch (e: any) {
      setDriveError(e.message);
    } finally {
      setDriveSyncing(false);
    }
  }, [project, mainFile, driveSyncing]);

  const disconnectDrive = React.useCallback(async () => {
    await fetch("/api/auth/google/status", { method: "DELETE" });
    setDriveConnected(false);
    setDriveLink(null);
    setDrivePath(null);
    setLastSynced(null);
  }, []);

  return (
    <aside className={`preview-panel${isVisibleOnTablet ? " panel-visible" : ""}`} aria-label="PDF preview" style={{ width, flexShrink: 0 }}>
      {/* Header */}
      <div className="panel-header" style={{ gap: 8, flexWrap: "nowrap", padding: "0 14px", minHeight: 55 }}>
        <span className="panel-header-label">PDF Preview</span>

        {/* Compile status pill */}
        <span style={{

          fontSize: "0.75rem", fontFamily: "var(--font-mono)", padding: "2px 8px",
          borderRadius: 4, whiteSpace: "nowrap",
          background:
            compileState === "success" ? "rgba(100,200,100,0.14)"
          : compileState === "error"   ? "rgba(200,80,80,0.18)"
          : "rgba(200,169,110,0.13)",
          color:
            compileState === "success" ? "var(--ink-success)"
          : compileState === "error"   ? "var(--ink-danger)"
          : "var(--lamp)",
        }}>
          {spinning ? "⟳ compiling…"
           : compileState === "success" ? `✓ ${resolvedEngine ? `${resolvedEngine} · ` : ""}${errorCount}e ${warningCount}w`
           : compileState === "error"   ? `✗ ${errorCount} error${errorCount !== 1 ? "s" : ""}`
           : "auto"}
        </span>

        <div style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto", flexShrink: 0, position: "relative" }}>
          {spinning ? (
            <button
              onClick={onStopCompile}
              title="Stop running compilation"
              style={{
                display: "flex", alignItems: "center", gap: 5,
                padding: "6px 12px",
                background: "rgba(200,80,80,0.18)",
                border: "1px solid rgba(200,80,80,0.45)",
                borderRadius: "var(--r-sm)",
                color: "var(--ink-danger)",
                fontFamily: "var(--font-ui)", fontWeight: 600, fontSize: "0.8125rem",
                cursor: "pointer", whiteSpace: "nowrap",
              }}
            >
              ■ Stop
            </button>
          ) : (
            <div style={{ display: "flex", alignItems: "stretch", position: "relative" }}>
              <button
                onClick={() => onManualCompile(false)}
                disabled={!project || !mainFile}
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  padding: "6px 11px",
                  background: "rgba(200,169,110,0.16)",
                  border: "1px solid rgba(200,169,110,0.4)",
                  borderRight: "none",
                  borderRadius: "var(--r-sm) 0 0 var(--r-sm)",
                  color: "var(--lamp)",
                  fontFamily: "var(--font-ui)", fontWeight: 600, fontSize: "0.8125rem",
                  cursor: !project || !mainFile ? "not-allowed" : "pointer",
                  opacity: !project || !mainFile ? 0.45 : 1,
                  whiteSpace: "nowrap",
                }}
              >
                <span>▶</span>
                Compile
              </button>
              <button
                onClick={() => setCompileMenuOpen((v) => !v)}
                disabled={!project || !mainFile}
                title="Compile options (Recompile from scratch, Clear cache, Word count)"
                style={{
                  padding: "6px 6px",
                  background: "rgba(200,169,110,0.16)",
                  border: "1px solid rgba(200,169,110,0.4)",
                  borderRadius: "0 var(--r-sm) var(--r-sm) 0",
                  color: "var(--lamp)",
                  fontSize: "0.6875rem",
                  cursor: !project || !mainFile ? "not-allowed" : "pointer",
                  opacity: !project || !mainFile ? 0.45 : 1,
                }}
              >
                ▾
              </button>
              {compileMenuOpen && (
                <div
                  className="ctx-menu"
                  style={{ position: "absolute", top: "calc(100% + 4px)", right: 0, minWidth: 190, zIndex: 100 }}
                  onMouseLeave={() => setCompileMenuOpen(false)}
                >
                  <div className="ctx-menu-item" onClick={() => { setCompileMenuOpen(false); onManualCompile(false); }}>
                    ▶ Recompile (Incremental)
                  </div>
                  <div className="ctx-menu-item" style={{ color: "var(--lamp)" }} onClick={() => { setCompileMenuOpen(false); onManualCompile(true); }}>
                    ↻ Recompile from Scratch
                  </div>
                  <div className="ctx-menu-item" onClick={() => { setCompileMenuOpen(false); onClearCache(); }}>
                    🧹 Clear Build Cache
                  </div>
                  <div className="ctx-menu-sep" />
                  <div className="ctx-menu-item" onClick={() => { setCompileMenuOpen(false); runWordCount(); }}>
                    ∑ Word Count
                  </div>
                  {onRunAudit && (
                    <div className="ctx-menu-item" onClick={() => { setCompileMenuOpen(false); onRunAudit(); }}>
                      ✓ Pre-flight Project Audit
                    </div>
                  )}
                  {project && (
                    <div
                      className="ctx-menu-item"
                      onClick={() => {
                        setCompileMenuOpen(false);
                        const mf = targetFile || "main.tex";
                        const a = document.createElement("a");
                        a.href = `/api/projects/${encodeURIComponent(project)}/export-arxiv?mainFile=${encodeURIComponent(mf)}`;
                        a.download = `${project}-arxiv-submission.zip`;
                        a.click();
                      }}
                    >
                      📦 Export arXiv Bundle (.zip)
                    </div>
                  )}
                  {onShareProject && (
                    <div className="ctx-menu-item" onClick={() => { setCompileMenuOpen(false); onShareProject(); }}>
                      🔗 Create Read-Only Share Link
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* PDF Viewer switcher */}
          <div
            role="group"
            aria-label="PDF viewer selector"
            style={{
              display: "inline-flex",
              border: "1px solid var(--rule-soft)",
              borderRadius: "var(--r-sm)",
              overflow: "hidden",
              flexShrink: 0,
            }}
          >
            {(["pdfjs", "native"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => handleSelectPdfViewer(mode)}
                title={mode === "pdfjs" ? "PDF.js canvas viewer (SyncTeX, dark invert, zoom)" : "Browser built-in PDF viewer (iframe, native find/select)"}
                style={{
                  padding: "5px 8px",
                  fontSize: "0.72rem",
                  fontFamily: "var(--font-ui)",
                  fontWeight: 600,
                  border: "none",
                  cursor: "pointer",
                  background: pdfViewerMode === mode ? "rgba(200,169,110,0.18)" : "transparent",
                  color: pdfViewerMode === mode ? "var(--lamp)" : "var(--quill-muted)",
                }}
              >
                {mode === "pdfjs" ? "PDF.js" : "Native"}
              </button>
            ))}
          </div>

          {/* Logs toggle */}
          <button
            onClick={() => setLogsDrawerOpen((v) => !v)}
            disabled={!project}
            title="Toggle Logs, Diagnostics & Output Files"
            style={{
              display: "flex", alignItems: "center", gap: 4,
              padding: "6px 9px",
              background: logsDrawerOpen ? "rgba(200,169,110,0.18)" : "transparent",
              border: `1px solid ${logsDrawerOpen ? "rgba(200,169,110,0.4)" : "var(--rule-soft)"}`,
              borderRadius: "var(--r-sm)",
              color: compileState === "error" ? "var(--ink-danger)" : logsDrawerOpen ? "var(--lamp)" : "var(--quill-secondary)",
              fontFamily: "var(--font-ui)", fontWeight: 600, fontSize: "0.75rem",
              cursor: !project ? "not-allowed" : "pointer",
              opacity: !project ? 0.45 : 1,
              whiteSpace: "nowrap",
            }}
          >
            Logs
          </button>

          {/* Download */}
          <button
            onClick={onDownload}
            disabled={!pdfSrc}
            style={{
              display: "flex", alignItems: "center", gap: 6,
              padding: "6px 12px",
              background: pdfSrc ? "rgba(78,201,176,0.1)" : "transparent",
              border: `1px solid ${pdfSrc ? "rgba(78,201,176,0.35)" : "var(--rule-soft)"}`,
              borderRadius: "var(--r-sm)",
              color: pdfSrc ? "#4ec9b0" : "var(--quill-muted)",
              fontFamily: "var(--font-ui)", fontWeight: 600, fontSize: "0.8125rem",
              cursor: !pdfSrc ? "not-allowed" : "pointer",
              opacity: !pdfSrc ? 0.45 : 1,
              transition: "background 0.15s ease, opacity 0.15s ease",
              whiteSpace: "nowrap",
            }}
          >
            ⬇ PDF
          </button>

          {/* Drive button */}
          {!driveConnected ? (
            <button
              onClick={connectDrive}
              title="Connect Google Drive to sync your PDF"
              style={{
                display: "flex", alignItems: "center", gap: 5,
                padding: "6px 12px",
                background: "rgba(66,133,244,0.10)",
                border: "1px solid rgba(66,133,244,0.35)",
                borderRadius: "var(--r-sm)",
                color: "#4285f4",
                fontFamily: "var(--font-ui)", fontWeight: 600, fontSize: "0.8125rem",
                cursor: "pointer", whiteSpace: "nowrap",
                transition: "background 0.15s ease",
              }}
            >
              <DriveIcon /> Drive
            </button>
          ) : (
            <button
              onClick={syncToDrive}
              disabled={!pdfSrc || driveSyncing}
              title={lastSynced ? `Last synced ${lastSynced.toLocaleTimeString()}` : "Sync PDF to Google Drive"}
              style={{
                display: "flex", alignItems: "center", gap: 5,
                padding: "6px 12px",
                background: driveSyncing ? "rgba(52,168,83,0.06)" : "rgba(52,168,83,0.12)",
                border: "1px solid rgba(52,168,83,0.35)",
                borderRadius: "var(--r-sm)",
                color: "#34a853",
                fontFamily: "var(--font-ui)", fontWeight: 600, fontSize: "0.8125rem",
                cursor: (!pdfSrc || driveSyncing) ? "not-allowed" : "pointer",
                opacity: (!pdfSrc || driveSyncing) ? 0.55 : 1,
                transition: "background 0.15s ease, opacity 0.15s ease",
                whiteSpace: "nowrap",
              }}
            >
              <DriveIcon color="#34a853" />
              {driveSyncing ? "Syncing…" : lastSynced ? "↺ Sync" : "↑ Sync"}
            </button>
          )}
        </div>
      </div>

      {/* Drive status bar */}
      {driveConnected && (
        <div style={{
          display: "flex", alignItems: "center", gap: 8,
          padding: "5px 14px",
          borderBottom: "1px solid var(--rule-faint)",
          background: "rgba(52,168,83,0.04)",
          flexShrink: 0, overflow: "hidden",
        }}>
          <DriveIcon color="#34a853" size={12} />
          <div style={{ fontSize: "0.6875rem", color: "var(--quill-muted)", flex: 1, minWidth: 0 }}>
            {driveError ? (
              <span style={{ color: "var(--ink-danger)" }}>{driveError}</span>
            ) : lastSynced ? (
              <>
                <span style={{ opacity: 0.65 }}>{lastSynced.toLocaleTimeString()}</span>
                {" · "}
                {drivePath && (
                  <span
                    title={drivePath}
                    style={{
                      fontFamily: "var(--font-mono)", fontSize: "0.625rem",
                      color: "var(--quill-tertiary)",
                      overflow: "hidden", textOverflow: "ellipsis",
                      maxWidth: "calc(100% - 80px)", display: "inline-block",
                      verticalAlign: "middle", whiteSpace: "nowrap",
                    }}
                  >
                    {drivePath}
                  </span>
                )}
                {" · "}
                <a href={driveLink ?? "#"} target="_blank" rel="noreferrer"
                  style={{ color: "#4285f4", textDecoration: "none", whiteSpace: "nowrap" }}>
                  Open ↗
                </a>
              </>
            ) : (
              "Connected — click ↑ Sync to upload PDF"
            )}
          </div>
          <button
            onClick={disconnectDrive}
            title="Disconnect Google Drive"
            style={{ background: "none", border: "none", cursor: "pointer", color: "var(--quill-muted)", fontSize: "0.6875rem", padding: "1px 4px", flexShrink: 0 }}
          >
            disconnect
          </button>
        </div>
      )}

      {/* Main area: PDF or placeholder */}
      <div style={{ flex: 1, position: "relative", minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
        {/* PDF viewer — user choice between PDF.js (SyncTeX) and browser native iframe */}
        {pdfKey > 0 && pdfRawUrl && pdfSrc ? (
          pdfViewerMode === "pdfjs" ? (
            <PdfJsViewer
              pdfUrl={pdfRawUrl}
              pdfKey={pdfKey}
              highlightBox={highlightBox}
              onDoubleClickPoint={onInverseSynctex}
              darkModePdf={darkModePdf}
              onToggleDarkModePdf={() => setDarkModePdf((v) => !v)}
            />
          ) : (
            <iframe
              key={pdfKey}
              src={pdfSrc}
              style={{ width: "100%", flex: 1, border: "none", display: "block", minHeight: 0 }}
              title="PDF Preview"
            />
          )
        ) : (
          <div className="preview-placeholder" style={{ flex: 1 }}>
            <div style={{
              width: "100%", maxWidth: 180, aspectRatio: "210/297",
              background: "#f8f5ee", borderRadius: "var(--r-xs)",
              border: "1px solid var(--rule-soft)", boxShadow: "0 2px 12px rgba(0,0,0,0.25)",
              display: "flex", flexDirection: "column", padding: 16, gap: 6, flexShrink: 0,
            }}>
              {[62, 44, 0, 100, 100, 80, 100, 90, 100, 65].map((w, i) =>
                w === 0 ? <div key={i} style={{ height: 8 }} /> :
                <div key={i} style={{ height: i < 2 ? (i === 0 ? 3 : 2) : 1.5, width: `${w}%`, background: "#2a2520", borderRadius: 1, opacity: i < 2 ? (i === 1 ? 0.5 : 1) : 0.35, marginTop: 2 }} />
              )}
            </div>
            <p className="preview-placeholder-text" style={{ maxWidth: 180, marginTop: 12 }}>
              {project && mainFile
                ? `Editing ${mainFile} — PDF updates 2s after you stop typing.`
                : "Open a .tex file to start auto-compiling."}
            </p>
          </div>
        )}

        {/* Spinning overlay while compiling */}
        {spinning && (
          <div style={{
            position: "absolute", inset: 0, background: "rgba(0,0,0,0.28)",
            display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
            gap: 10, backdropFilter: "blur(1px)", zIndex: 10, pointerEvents: "none",
          }}>
            <div style={{
              width: 34, height: 34, borderRadius: "50%",
              border: "3px solid rgba(200,169,110,0.25)",
              borderTopColor: "var(--lamp)",
              animation: "spin 0.7s linear infinite",
            }} />
            <span style={{ fontSize: "0.8125rem", color: "#fff", fontFamily: "var(--font-mono)" }}>
              {compileState === "syncing" ? "Syncing…" : "Compiling…"}
            </span>
          </div>
        )}
      </div>

      {/* Word count result bar */}
      {wordCountResult && (
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "5px 12px", borderTop: "1px solid var(--rule-soft)",
          background: "var(--ink-raised)", fontSize: "0.75rem", fontFamily: "var(--font-mono)",
          color: wordCountResult.ok ? "var(--quill-secondary)" : "var(--ink-danger)",
        }}>
          <span>
            {wordCountResult.ok
              ? `∑ ${wordCountResult.totalWords} words (${wordCountResult.method}${wordCountResult.wordsInHeaders !== undefined ? ` · ${wordCountResult.wordsInHeaders} headers · ${wordCountResult.wordsInCaptions} captions` : ""})`
              : `Word count failed: ${wordCountResult.error}`}
          </span>
          <button onClick={() => setWordCountResult(null)} style={{ background: "none", border: "none", color: "var(--quill-muted)", cursor: "pointer" }}>✕</button>
        </div>
      )}

      {/* Overleaf-style Logs, Diagnostics & Output Files drawer */}
      {logsDrawerOpen && (
        <div style={{
          borderTop: compileState === "error" ? "2px solid var(--ink-danger)" : "1px solid var(--rule-standard)",
          background: compileState === "error" ? "rgba(180,40,40,0.06)" : "var(--ink-raised)",
          flexShrink: 0,
          height: 240,
          display: "flex",
          flexDirection: "column",
        }}>
          <div style={{
            padding: "4px 10px",
            borderBottom: "1px solid var(--rule-faint)",
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}>
            {(["issues", "raw", "outputs"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setLogsTab(tab)}
                style={{
                  background: logsTab === tab ? "rgba(200,169,110,0.16)" : "transparent",
                  border: "none",
                  borderRadius: "var(--r-xs)",
                  padding: "3px 8px",
                  fontSize: "0.6875rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  color: logsTab === tab ? "var(--lamp)" : "var(--quill-muted)",
                }}
              >
                {tab === "issues"
                  ? `Issues (${errorCount}e / ${warningCount}w)`
                  : tab === "raw"
                    ? "Raw Log"
                    : `Output Files (${outputFiles.length})`}
              </button>
            ))}
            <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
              {logsTab === "raw" && (
                <>
                  <input
                    type="text"
                    placeholder="Filter log…"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    style={{
                      width: 110, padding: "2px 6px", fontSize: "0.6875rem",
                      background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                      borderRadius: "var(--r-xs)", color: "var(--quill-primary)",
                      fontFamily: "var(--font-mono)", outline: "none",
                    }}
                  />
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(compileLog);
                      setCopiedError(true);
                      setTimeout(() => setCopiedError(false), 1500);
                    }}
                    className="btn-sm"
                    style={{ fontSize: "0.65rem", padding: "2px 7px" }}
                  >
                    {copiedError ? "Copied!" : "Copy"}
                  </button>
                </>
              )}
              {logsTab === "issues" && warningCount > 0 && (
                <button
                  onClick={() => {
                    const warningsText = compileLog.split("\n").filter((l: string) => l.toLowerCase().includes("warning")).join("\n");
                    navigator.clipboard.writeText(warningsText);
                    setCopiedWarning(true);
                    setTimeout(() => setCopiedWarning(false), 1500);
                  }}
                  className="btn-sm"
                  style={{ fontSize: "0.65rem", padding: "2px 7px" }}
                >
                  {copiedWarning ? "Copied!" : "Copy Warnings"}
                </button>
              )}
              <button
                onClick={() => setLogsDrawerOpen(false)}
                style={{ background: "none", border: "none", color: "var(--quill-muted)", cursor: "pointer", fontSize: "0.875rem" }}
                title="Close Logs"
              >
                ✕
              </button>
            </div>
          </div>

          <div style={{ flex: 1, overflow: "auto", padding: "6px 10px" }}>
            {logsTab === "issues" && (
              diagnostics.errors.length === 0 && diagnostics.warnings.length === 0 ? (
                <div style={{ fontSize: "0.75rem", color: "var(--quill-muted)", padding: 8 }}>
                  {compileLog ? "No errors or warnings detected in last compile." : "Compile the project to view diagnostics."}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {diagnostics.errors.map((err, idx) => (
                    <button
                      key={`err-${idx}`}
                      onClick={() => onJumpToLocation(err.file, err.line)}
                      style={{
                        textAlign: "left",
                        padding: "5px 8px",
                        borderRadius: "var(--r-xs)",
                        background: "rgba(180,40,40,0.14)",
                        border: "1px solid rgba(180,40,40,0.3)",
                        color: "#fca5a5",
                        fontFamily: "var(--font-mono)",
                        fontSize: "0.6875rem",
                        cursor: err.file || err.line ? "pointer" : "default",
                      }}
                    >
                      <strong>✗ {err.file || mainFile}{err.line ? `:${err.line}` : ""}</strong> — {err.message}
                      {err.detail && <div style={{ opacity: 0.75, marginTop: 2 }}>{err.detail}</div>}
                    </button>
                  ))}
                  {diagnostics.warnings.map((warn, idx) => (
                    <button
                      key={`warn-${idx}`}
                      onClick={() => onJumpToLocation(warn.file, warn.line)}
                      style={{
                        textAlign: "left",
                        padding: "4px 8px",
                        borderRadius: "var(--r-xs)",
                        background: "rgba(200,169,110,0.08)",
                        border: "1px solid rgba(200,169,110,0.2)",
                        color: "var(--lamp)",
                        fontFamily: "var(--font-mono)",
                        fontSize: "0.6875rem",
                        cursor: warn.file || warn.line ? "pointer" : "default",
                      }}
                    >
                      <strong>⚠ {warn.file || mainFile}{warn.line ? `:${warn.line}` : ""}</strong> — {warn.message}
                    </button>
                  ))}
                </div>
              )
            )}

            {logsTab === "raw" && (
              <pre style={{
                margin: 0, fontSize: "0.6875rem", lineHeight: 1.55,
                fontFamily: "var(--font-mono)", color: compileState === "error" ? "#fca5a5" : "var(--quill-secondary)",
                whiteSpace: "pre-wrap", wordBreak: "break-all",
              }}>
                {(logSearch.trim()
                  ? compileLog.split("\n").filter((l) => l.toLowerCase().includes(logSearch.toLowerCase())).join("\n")
                  : compileLog) || "No compilation log available yet."}
              </pre>
            )}

            {logsTab === "outputs" && (
              outputFiles.length === 0 ? (
                <div style={{ fontSize: "0.75rem", color: "var(--quill-muted)", padding: 8 }}>
                  No build output files found. Compile the project first.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {outputFiles.map((of) => (
                    <div
                      key={of.path}
                      style={{
                        display: "flex", alignItems: "center", justifyContent: "space-between",
                        padding: "4px 8px", borderRadius: "var(--r-xs)",
                        background: "var(--ink-base)", border: "1px solid var(--rule-faint)",
                        fontSize: "0.75rem", fontFamily: "var(--font-mono)",
                      }}
                    >
                      <span style={{ color: "var(--quill-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{of.path}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                        <span style={{ color: "var(--quill-muted)", fontSize: "0.6875rem" }}>{Math.max(1, Math.round(of.sizeBytes / 1024))} KB</span>
                        {project && (
                          <a
                            href={`/api/projects/${encodeURIComponent(project)}/output-files?file=${encodeURIComponent(of.path)}`}
                            download={of.name}
                            style={{ color: "var(--lamp)", textDecoration: "none", fontSize: "0.6875rem" }}
                          >
                            ⬇
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        </div>
      )}

      <details className="compiler-settings-drawer" open={settingsOpen} onToggle={(e) => setSettingsOpen(e.currentTarget.open)}>
        <summary className="compiler-settings-summary">
          <span>⚙ Settings</span>
          <span style={{ fontSize: "0.6875rem", color: "var(--quill-muted)" }}>
            {settingsSaveState === "saving" ? "saving…"
              : settingsSaveState === "saved" ? "✓ committed"
              : settingsSaveState === "error" ? "✗ save failed"
              : `${settings.engine} · ${settings.mode}`}
          </span>
        </summary>
        <div className="compiler-settings-body">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "0.6875rem", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--quill-muted)" }}>PDF Viewer</span>
            <select
              value={pdfViewerMode}
              onChange={(e) => handleSelectPdfViewer(e.target.value as "pdfjs" | "native")}
              style={{
                background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                borderRadius: "var(--r-sm)", color: "var(--quill-secondary)",
                fontSize: "0.75rem", fontFamily: "var(--font-mono)",
                cursor: "pointer", outline: "none", padding: "2px 6px",
              }}
            >
              <option value="pdfjs">PDF.js (SyncTeX)</option>
              <option value="native">Browser Native</option>
            </select>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "0.6875rem", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--quill-muted)" }}>Engine</span>
            <select
              value={settings.engine}
              onChange={e => onSettingsChange({ ...settings, engine: e.target.value as Engine }, true)}
              style={{
                background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                borderRadius: "var(--r-sm)", color: "var(--quill-secondary)",
                fontSize: "0.75rem", fontFamily: "var(--font-mono)",
                cursor: "pointer", outline: "none", padding: "2px 6px",
              }}
            >
              <option value="auto">auto-detect</option>
              <option value="pdflatex">pdflatex</option>
              <option value="xelatex">xelatex</option>
              <option value="lualatex">lualatex</option>
              <option value="latexmk">latexmk</option>
            </select>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "0.6875rem", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--quill-muted)" }}>Compile Target</span>
            <select
              value={settings.compileTarget}
              onChange={e => onSettingsChange({ ...settings, compileTarget: e.target.value as "current" | "root" }, true)}
              style={{
                background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                borderRadius: "var(--r-sm)", color: "var(--quill-secondary)",
                fontSize: "0.75rem", fontFamily: "var(--font-mono)",
                cursor: "pointer", outline: "none", padding: "2px 6px",
                maxWidth: 140, textOverflow: "ellipsis", whiteSpace: "nowrap"
              }}
            >
              <option value="current">Current file</option>
              <option value="root">Root: {settings.rootFile || "not set"}</option>
            </select>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "0.6875rem", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--quill-muted)" }}>Root File</span>
            <select
              value={settings.rootFile || ""}
              onChange={(e) => {
                const nextRoot = e.target.value || null;
                onSettingsChange(
                  {
                    ...settings,
                    rootFile: nextRoot,
                    rootManuallyCleared: nextRoot === null,
                  },
                  true
                );
              }}
              style={{
                background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                borderRadius: "var(--r-sm)", color: "var(--quill-secondary)",
                fontSize: "0.75rem", fontFamily: "var(--font-mono)",
                cursor: "pointer", outline: "none", padding: "2px 6px",
                maxWidth: 140, textOverflow: "ellipsis", whiteSpace: "nowrap",
              }}
            >
              <option value="">None (use current)</option>
              {Array.from(new Set([...(settings.rootFile ? [settings.rootFile] : []), ...texFiles])).map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <span style={{ fontSize: "0.6875rem", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--quill-muted)" }}>Compile</span>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <select
                value={settings.mode}
                onChange={e => onSettingsChange({ ...settings, mode: e.target.value as CompileMode }, true)}
                style={{
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-secondary)",
                  fontSize: "0.75rem", fontFamily: "var(--font-mono)",
                  cursor: "pointer", outline: "none", padding: "2px 6px",
                }}
              >
                <option value="debounced">Auto (2s)</option>
                <option value="live">Live (500ms)</option>
                <option value="interval">Every N seconds</option>
                <option value="manual">Manual</option>
              </select>
              {settings.mode === "interval" && (
                <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                  <input
                    type="number"
                    min={5} max={300} step={5}
                    value={settings.intervalSeconds}
                    onChange={e => onSettingsChange({ ...settings, intervalSeconds: Math.max(5, Number(e.target.value)) }, false)}
                    style={{
                      width: 48, padding: "2px 5px",
                      background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                      borderRadius: "var(--r-sm)", color: "var(--quill-secondary)",
                      fontSize: "0.75rem", fontFamily: "var(--font-mono)", outline: "none",
                      textAlign: "center",
                    }}
                  />
                  <span style={{ fontSize: "0.6875rem", color: "var(--quill-muted)" }}>s</span>
                </div>
              )}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "0.6875rem", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--quill-muted)" }}>Auto-save</span>
            <select
              value={settings.autoSaveSeconds}
              onChange={e => onSettingsChange({ ...settings, autoSaveSeconds: Number(e.target.value) }, true)}
              style={{
                background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                borderRadius: "var(--r-sm)", color: "var(--quill-secondary)",
                fontSize: "0.75rem", fontFamily: "var(--font-mono)",
                cursor: "pointer", outline: "none", padding: "2px 6px",
              }}
            >
              <option value={2}>After 2s</option>
              <option value={3}>After 3s</option>
              <option value={5}>After 5s</option>
              <option value={10}>After 10s</option>
              <option value={0}>Disabled</option>
            </select>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 2 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: "0.6875rem", color: "var(--quill-secondary)", cursor: "pointer" }} title="Enable -shell-escape for minted / svg packages">
              <input
                type="checkbox"
                checked={settings.shellEscape}
                onChange={(e) => onSettingsChange({ ...settings, shellEscape: e.target.checked }, true)}
                style={{ accentColor: "var(--lamp)" }}
              />
              shell-escape
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: "0.6875rem", color: "var(--quill-secondary)", cursor: "pointer" }} title="Stop immediately on first LaTeX error">
              <input
                type="checkbox"
                checked={settings.haltOnError}
                onChange={(e) => onSettingsChange({ ...settings, haltOnError: e.target.checked }, true)}
                style={{ accentColor: "var(--lamp)" }}
              />
              halt-on-error
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: "0.6875rem", color: "var(--quill-secondary)", cursor: "pointer" }} title="Fast syntax/reference check without embedding images">
              <input
                type="checkbox"
                checked={settings.draftMode}
                onChange={(e) => onSettingsChange({ ...settings, draftMode: e.target.checked }, true)}
                style={{ accentColor: "var(--lamp)" }}
              />
              draft
            </label>
          </div>
        </div>
      </details>

    </aside>
  );
}

// ── Partial Code Snippet Merger ──────────────────────────────────────────────
export function mergePartialSnippet(original: string, snippet: string): string {
  if (!original || !original.trim()) return snippet;
  const trimmedSnippet = snippet.trim();
  if (!trimmedSnippet) return original;

  // 1. If snippet is already a complete LaTeX document, return directly
  if (
    trimmedSnippet.startsWith("\\documentclass") ||
    (trimmedSnippet.includes("\\begin{document}") && trimmedSnippet.includes("\\end{document}"))
  ) {
    return snippet;
  }

  let result = original;

  // 2. Extract and replace \newcommand / \renew\provide\command / \titleformat / \setlist blocks
  const commandRegex = /(\\(?:new|renew|provide)command\*?\s*\{?\\\w+\}?[\s\S]*?)(?=\\(?:new|renew|provide)command|\n\n\\|\n\\begin|\n%-----------|$)/g;
  const snippetCommands = Array.from(trimmedSnippet.matchAll(commandRegex));

  if (snippetCommands.length > 0) {
    for (const match of snippetCommands) {
      const fullCmd = match[1].trim();
      const nameMatch = fullCmd.match(/\\(?:new|renew|provide)command\*?\s*\{?(\\w+)\}?/);
      if (nameMatch) {
        const cmdSymbol = nameMatch[1];
        const targetRegex = new RegExp(
          `(\\\\(?:new|renew|provide)command\\*?\\s*\\{?\\\\${cmdSymbol}\\}?[\\s\\S]*?)(?=\\\\(?:new|renew|provide)command|\\n\\n\\\\|\\n\\\\begin|\\n%-----------|$)`
        );
        if (targetRegex.test(result)) {
          result = result.replace(targetRegex, fullCmd);
        }
      }
    }
  }

  // 3. Section/Comment block replacement (%-----------SECTION-----------)
  const sectionCommentRegex = /(%-----------[A-Z0-9 &_\-]+-----------\n[\s\S]*?)(?=%-----------|\n\\end\{document\}|$)/gi;
  const snippetSections = Array.from(trimmedSnippet.matchAll(sectionCommentRegex));

  if (snippetSections.length > 0) {
    for (const match of snippetSections) {
      const blockText = match[1].trim();
      const headerLine = blockText.split("\n")[0].trim();
      if (headerLine.startsWith("%-----------")) {
        const escapedHeader = headerLine.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const origSecRegex = new RegExp(`(${escapedHeader}\\n[\\s\\S]*?)(?=%-----------|\\n\\\\end\\{document\\}|$)`, "i");
        if (origSecRegex.test(result)) {
          result = result.replace(origSecRegex, blockText + "\n\n");
        }
      }
    }
  }

  // 4. Line-based fuzzy block replacement matching first and last lines
  if (result === original && snippetCommands.length === 0 && snippetSections.length === 0) {
    const snippetLines = trimmedSnippet.split("\n").map(l => l.trim()).filter(Boolean);
    if (snippetLines.length >= 2) {
      const firstLine = snippetLines[0];
      const lastLine = snippetLines[snippetLines.length - 1];

      const origLines = result.split("\n");
      let startIdx = -1;
      let endIdx = -1;

      for (let i = 0; i < origLines.length; i++) {
        if (origLines[i].trim() === firstLine) {
          startIdx = i;
          break;
        }
      }

      if (startIdx !== -1) {
        for (let j = startIdx; j < origLines.length; j++) {
          if (origLines[j].trim() === lastLine) {
            endIdx = j;
            break;
          }
        }
      }

      if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
        const before = origLines.slice(0, startIdx).join("\n");
        const after = origLines.slice(endIdx + 1).join("\n");
        result = `${before}\n${snippet}\n${after}`;
      }
    }
  }

  return result;
}

// ── AppShell ──────────────────────────────────────────────────────────────────
export default function AppShell() {
  const [project,      setProject]      = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent,  setFileContent]  = useState("");
  const [fileLoading,  setFileLoading]  = useState(false);
  const [saveState,    setSaveState]    = useState<SaveState>("idle");

  const [compileState,   setCompileState]   = useState<CompileState>("idle");
  const [compileLog,     setCompileLog]     = useState("");
  const [resolvedEngine, setResolvedEngine] = useState<string | null>(null);
  const [diagnostics,    setDiagnostics]    = useState<{ errors: DiagnosticEntry[]; warnings: DiagnosticEntry[] }>({ errors: [], warnings: [] });
  const [errorCount,     setErrorCount]     = useState(0);
  const [warningCount,   setWarningCount]   = useState(0);
  const [pdfKey,         setPdfKey]         = useState(0);
  const [mainFile,       setMainFile]       = useState<string | null>(null);
  const [jumpToLine,     setJumpToLine]     = useState<{ line: number; nonce: number } | null>(null);
  const [syncingProject, setSyncingProject] = useState(false);

  // Panel widths — start with SSR-safe defaults, sync from localStorage after mount
  const [railWidth,    setRailWidth]    = useState(200);
  const [previewWidth, setPreviewWidth] = useState(280);

  // Mobile tab
  const [mobileTab, setMobileTab] = useState<"files"|"editor"|"preview">("editor");
  const [showTabletPreview, setShowTabletPreview] = useState(false);
  // Version history panel
  const [showHistory,       setShowHistory]       = useState(false);
  // Copilot drawer panel
  const [showCopilot,       setShowCopilot]       = useState(true);
  const [copilotHeight,     setCopilotHeight]     = useState(260);
  const [editorRestoreKey,  setEditorRestoreKey]  = useState(0);
  const [pendingDiff, setPendingDiff] = useState<{ original: string; modified: string; filePath: string } | null>(null);
  const pendingDiffRef = useRef<{ original: string; modified: string; filePath: string } | null>(null);
  useEffect(() => { pendingDiffRef.current = pendingDiff; }, [pendingDiff]);

  // Compiler settings — persisted to GitHub (.overleaf.json) per project
  // localStorage is used as an instant-boot cache to avoid SSR flicker.
  const [compilerSettings, setCompilerSettings] = useState(DEFAULT_SETTINGS);
  const [settingsSaveState, setSettingsSaveState] = useState<SettingsSaveState>("idle");
  const [treeRefreshNonce, setTreeRefreshNonce] = useState(0);
  const [projectFilesList, setProjectFilesList] = useState<string[]>([]);
  const [railTab, setRailTab] = useState<"files" | "outline">("files");
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [dirtyTabs, setDirtyTabs] = useState<Record<string, boolean>>({});
  const [liveEditorValue, setLiveEditorValue] = useState("");
  const [mermaidSplit, setMermaidSplit] = useState(true);
  const [synctexHighlight, setSynctexHighlight] = useState<SynctexHighlightBox | null>(null);
  const [showProjectHistory, setShowProjectHistory] = useState(false);
  const [shareModal, setShareModal] = useState<{ loading: boolean; shareUrl?: string; rawPdfUrl?: string; mode?: string; error?: string } | null>(null);
  const [auditModal, setAuditModal] = useState<{ loading: boolean; report?: any; error?: string } | null>(null);
  const [citeModal, setCiteModal] = useState<{ open: boolean; identifier: string; loading: boolean; result?: any; error?: string }>({
    open: false, identifier: "", loading: false,
  });

  const unsavedDraftsRef = useRef<Record<string, string>>({});
  const savedContentsRef = useRef<Record<string, string>>({});
  const fileCacheRef = useRef<Record<string, string>>({});
  const settingsSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedSettingsProjectRef = useRef<string | null>(null);
  const pendingSettingsPayloadRef = useRef<{ project: string; settings: any } | null>(null);

  const fetchProjectFiles = useCallback(async (projName: string) => {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projName)}/tree?recursive=true`);
      const data = await res.json();
      if (data.ok && Array.isArray(data.entries)) {
        const files = data.entries.filter((e: any) => e.type === "file").map((e: any) => e.path);
        setProjectFilesList(files);
      }
    } catch (err) {
      console.error("Failed to fetch project files:", err);
    }
  }, []);

  useEffect(() => {
    if (project) {
      fetchProjectFiles(project);
    } else {
      setProjectFilesList([]);
    }
  }, [project, treeRefreshNonce, fetchProjectFiles]);

  useEffect(() => {
    if (selectedFile && fileContent) {
      fileCacheRef.current[selectedFile] = fileContent;
    }
  }, [selectedFile, fileContent]);
  // Track which project we last saved settings for (avoids stale saves on project switch)
  const settingsProjectRef = useRef<string | null>(null);

  useEffect(() => {
    const r = Number(localStorage.getItem(RAIL_KEY));
    const p = Number(localStorage.getItem(PREVIEW_KEY));
    const storedC = localStorage.getItem(COPILOT_KEY);
    if (r > 0) setRailWidth(r);
    if (p > 0) setPreviewWidth(p);
    if (storedC !== null) {
      const c = Number(storedC);
      if (c > 0) setCopilotHeight(c);
    } else if (typeof window !== "undefined") {
      setCopilotHeight(window.innerHeight / 2);
    }
  }, []);

  useEffect(() => { localStorage.setItem(RAIL_KEY,    String(railWidth));    }, [railWidth]);
  useEffect(() => { localStorage.setItem(PREVIEW_KEY, String(previewWidth)); }, [previewWidth]);
  useEffect(() => { localStorage.setItem(COPILOT_KEY, String(copilotHeight)); }, [copilotHeight]);

  const persistSettingsToRemote = useCallback(async (projName: string, toSave: any) => {
    setSettingsSaveState("saving");
    pendingSettingsPayloadRef.current = null;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projName)}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: toSave }),
        keepalive: true,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setSettingsSaveState("saved");
        setTimeout(() => setSettingsSaveState((cur) => (cur === "saved" ? "idle" : cur)), 2500);
      } else {
        setSettingsSaveState("error");
      }
    } catch {
      setSettingsSaveState("error");
    }
  }, []);

  const flushPendingSettingsSave = useCallback(() => {
    if (settingsSaveTimer.current) {
      clearTimeout(settingsSaveTimer.current);
      settingsSaveTimer.current = null;
    }
    const pending = pendingSettingsPayloadRef.current;
    if (pending) {
      persistSettingsToRemote(pending.project, pending.settings);
    }
  }, [persistSettingsToRemote]);

  useEffect(() => {
    const handleUnload = () => { flushPendingSettingsSave(); };
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      window.removeEventListener("beforeunload", handleUnload);
      flushPendingSettingsSave();
    };
  }, [flushPendingSettingsSave]);

  // ── Load project settings from GitHub when project changes ────────────────
  useEffect(() => {
    loadedSettingsProjectRef.current = null;
    setSettingsSaveState("idle");

    if (!project) {
      setCompilerSettings(DEFAULT_SETTINGS);
      settingsProjectRef.current = null;
      return;
    }

    let cancelled = false;
    settingsProjectRef.current = project;
    const cacheKey = `${SETTINGS_KEY}-${project}`;
    let initial = { ...DEFAULT_SETTINGS };
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) initial = { ...DEFAULT_SETTINGS, ...JSON.parse(cached) };
    } catch {}
    setCompilerSettings(initial);

    fetch(`/api/projects/${encodeURIComponent(project)}/settings`)
      .then(r => r.json())
      .then(data => {
        if (cancelled) return;
        if (data.ok && data.settings) {
          const merged = { ...DEFAULT_SETTINGS, ...data.settings };
          setCompilerSettings(merged);
          if (data.settings.mainFile) {
            setMainFile(data.settings.mainFile);
            currentMainFile.current = data.settings.mainFile;
          }
          localStorage.setItem(cacheKey, JSON.stringify(merged));
        }
        loadedSettingsProjectRef.current = project;
      })
      .catch(() => {
        if (!cancelled) loadedSettingsProjectRef.current = project;
      });

    return () => { cancelled = true; };
  }, [project]);

  // If main.tex is added or present in project and rootFile hasn't been explicitly set/cleared, adopt main.tex as root
  useEffect(() => {
    if (!project || loadedSettingsProjectRef.current !== project) return;
    if (!compilerSettings.rootFile && !compilerSettings.rootManuallyCleared && projectFilesList.includes("main.tex")) {
      const next = { ...compilerSettings, rootFile: "main.tex", compileTarget: compilerSettings.compileTarget || ("root" as const) };
      setCompilerSettings(next);
      localStorage.setItem(`${SETTINGS_KEY}-${project}`, JSON.stringify(next));
      if (!currentMainFile.current) {
        setMainFile("main.tex");
        currentMainFile.current = "main.tex";
      }
    }
  }, [project, projectFilesList, compilerSettings]);

  // Explicit user-driven settings updater (commits immediately for discrete controls)
  const handleSettingsChange = useCallback((nextSettings: typeof DEFAULT_SETTINGS, immediate = true) => {
    setCompilerSettings(nextSettings);
    const proj = currentProject.current;
    if (!proj) return;

    const cacheKey = `${SETTINGS_KEY}-${proj}`;
    localStorage.setItem(cacheKey, JSON.stringify(nextSettings));

    const toSave = { ...nextSettings, mainFile: currentMainFile.current };
    pendingSettingsPayloadRef.current = { project: proj, settings: toSave };

    if (settingsSaveTimer.current) {
      clearTimeout(settingsSaveTimer.current);
      settingsSaveTimer.current = null;
    }

    if (immediate) {
      persistSettingsToRemote(proj, toSave);
    } else {
      settingsSaveTimer.current = setTimeout(() => {
        persistSettingsToRemote(proj, toSave);
      }, 300);
    }
  }, [persistSettingsToRemote]);

  const dragRail    = useCallback((dx: number) => setRailWidth(w    => clamp(w + dx,  80, 900)),  []);
  const dragPreview = useCallback((dx: number) => setPreviewWidth(w => clamp(w - dx, 150, 1100)), []);
  const dragCopilot = useCallback((dy: number) => setCopilotHeight(h => clamp(h - dy, 100, typeof window !== "undefined" ? Math.min(800, window.innerHeight * 0.7) : 600)), []);

  // Refs that survive re-renders for use in callbacks
  const autoCompileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSaveTimer    = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentContent   = useRef<string>("");        // latest editor content (possibly unsaved)
  const currentFile      = useRef<string | null>(null);
  const currentProject   = useRef<string | null>(null);
  const currentMainFile  = useRef<string | null>(null);
  const settingsRef      = useRef(compilerSettings); // always latest settings in callbacks
  const saveFileRef      = useRef<((c: string) => Promise<void>) | null>(null); // set after handleSaveFile defined

  // Keep refs in sync
  useEffect(() => { currentProject.current  = project;  }, [project]);
  useEffect(() => { currentFile.current     = selectedFile; }, [selectedFile]);
  useEffect(() => { currentMainFile.current = mainFile; }, [mainFile]);
  useEffect(() => { settingsRef.current = compilerSettings; }, [compilerSettings]);

  // When mainFile changes after settings load, persist it into .overleaf.json
  useEffect(() => {
    if (!project || !mainFile || loadedSettingsProjectRef.current !== project) return;
    const toSave = { ...settingsRef.current, mainFile };
    localStorage.setItem(`${SETTINGS_KEY}-${project}`, JSON.stringify(toSave));
    if (settingsSaveTimer.current) clearTimeout(settingsSaveTimer.current);
    settingsSaveTimer.current = setTimeout(() => {
      persistSettingsToRemote(project, toSave);
    }, 600);
  }, [mainFile, project, persistSettingsToRemote]);

  // Reset compile state when project changes
  useEffect(() => {
    setCompileState("idle");
    setCompileLog("");
    setResolvedEngine(null);
    setDiagnostics({ errors: [], warnings: [] });
    setErrorCount(0);
    setWarningCount(0);
    setPdfKey(0);
    currentContent.current = "";
    if (!project) setMainFile(null);
  }, [project]);

  // ── Core compile function ─────────────────────────────────────────────────
  const compile = useCallback(async (
    projectName: string,
    mf: string,
    overrides: { path: string; content: string }[] = [],
    cleanFirst = false,
  ) => {
    setCompileState("syncing");
    setCompileLog("");
    try {
      const s = settingsRef.current;
      const res = await fetch(`/api/projects/${encodeURIComponent(projectName)}/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mainFile: mf,
          engine: s.engine,
          cleanFirst,
          shellEscape: s.shellEscape,
          haltOnError: s.haltOnError,
          draftMode: s.draftMode,
          overrides,
        }),
      });
      const data = await res.json();

      if (data.engine) setResolvedEngine(data.engine);

      const fullLog = [
        data.log || "",
        data.error && !data.log?.includes(data.error) ? `\n[API error] ${data.error}` : "",
      ].filter(Boolean).join("");
      setCompileLog(fullLog);

      if (data.diagnostics) {
        setDiagnostics({
          errors: Array.isArray(data.diagnostics.errors) ? data.diagnostics.errors : [],
          warnings: Array.isArray(data.diagnostics.warnings) ? data.diagnostics.warnings : [],
        });
      } else {
        setDiagnostics({
          errors: Array.isArray(data.errors) ? data.errors : [],
          warnings: Array.isArray(data.warnings) ? data.warnings : [],
        });
      }

      if (data.ok) {
        setCompileState("success");
        setErrorCount(typeof data.errors === "number" ? data.errors : 0);
        setWarningCount(typeof data.warnings === "number" ? data.warnings : 0);
        if (!data.draftMode) setPdfKey(k => k + 1);
      } else if (data.aborted) {
        setCompileState("idle");
      } else {
        setCompileState("error");
        setErrorCount(
          typeof data.totalErrors === "number" ? data.totalErrors
          : Array.isArray(data.errors) ? data.errors.length
          : typeof data.errors === "number" ? data.errors
          : 1
        );
        setWarningCount(typeof data.totalWarnings === "number" ? data.totalWarnings : 0);
      }
    } catch (e: any) {
      setCompileState("error");
      setCompileLog(`Network / server error:\n${e.message}`);
      setErrorCount(1);
    }
  }, []);

  const handleStopCompile = useCallback(async () => {
    const proj = currentProject.current;
    if (!proj) return;
    try {
      await fetch(`/api/projects/${encodeURIComponent(proj)}/compile`, { method: "DELETE" });
      setCompileState("idle");
    } catch {}
  }, []);

  const handleClearCache = useCallback(async () => {
    const proj = currentProject.current;
    if (!proj) return;
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(proj)}/compile?clean=1`, { method: "DELETE" });
      const d = await r.json();
      setCompileLog(`Cleared ${d.cleanedCount ?? 0} cached build artifact(s).`);
      setCompileState("idle");
    } catch {}
  }, []);

  // ── Auto-compile: debounce delay based on mode ───────────────────────────
  const scheduleAutoCompile = useCallback(() => {
    const mode = settingsRef.current.mode;
    if (mode === "manual" || mode === "interval") return;
    const delay = mode === "live" ? 500 : 2000;
    if (autoCompileTimer.current) clearTimeout(autoCompileTimer.current);
    autoCompileTimer.current = setTimeout(() => {
      const proj = currentProject.current;
      const file = currentFile.current;
      const mf   = currentMainFile.current || file;
      if (!proj || !mf) return;
      const s = settingsRef.current;
      const relMf = mf.startsWith(`${proj}/`) ? mf.slice(proj.length + 1) : mf;
      const relFile = file && file.startsWith(`${proj}/`) ? file.slice(proj.length + 1) : file;
      const compileFile = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : relMf;
      compile(proj, compileFile, relFile ? [{ path: relFile, content: currentContent.current }] : []);
    }, delay);
  }, [compile]);

  // ── Real-time 1:1 sync with Docker filesystem / Git / MCP via SSE ─────────
  useEffect(() => {
    if (!project) return;
    let es: EventSource | null = null;
    let cancelled = false;

    const connect = () => {
      if (cancelled) return;
      const url = `/api/projects/${encodeURIComponent(project)}/watch`;
      es = new EventSource(url);

      es.addEventListener("fs-change", (event) => {
        try {
          const data = JSON.parse(event.data);
          const changedFiles: string[] = Array.isArray(data.files) ? data.files : [];

          // 1. Immediately refresh the file tree with zero delay
          setTreeRefreshNonce((n) => n + 1);
          fetchProjectFiles(project);

          // 1b. Reload project settings if .overleaf.json changed externally (e.g. MCP/git pull)
          if (changedFiles.some((f: string) => f.endsWith(".overleaf.json"))) {
            fetch(`/api/projects/${encodeURIComponent(project)}/settings`)
              .then((r) => r.json())
              .then((d) => {
                if (d.ok && d.settings) {
                  const merged = { ...DEFAULT_SETTINGS, ...d.settings };
                  setCompilerSettings(merged);
                  localStorage.setItem(`${SETTINGS_KEY}-${project}`, JSON.stringify(merged));
                }
              })
              .catch(() => {});
          }

          // 2. If the active open file was modified externally, refresh editor content
          const currentOpen = currentFile.current;
          if (currentOpen) {
            const relCurrent = currentOpen.startsWith(`${project}/`)
              ? currentOpen.slice(project.length + 1)
              : currentOpen;

            const isCurrentModified = changedFiles.some((f: string) => {
              const cleanF = f.replace(/\\/g, "/");
              return (
                cleanF === relCurrent ||
                cleanF === currentOpen ||
                cleanF.endsWith("/" + relCurrent) ||
                relCurrent.endsWith("/" + cleanF)
              );
            });

            if (isCurrentModified) {
              fetch(`/api/projects/${encodeURIComponent(project)}/file?path=${encodeURIComponent(currentOpen)}`)
                .then((r) => r.json())
                .then((d) => {
                  if (d.ok && typeof d.content === "string") {
                    setFileContent(d.content);
                    currentContent.current = d.content;
                    const s = settingsRef.current;
                    if (s.mode !== "manual") {
                      scheduleAutoCompile();
                    }
                  }
                })
                .catch(() => {});
            }
          }
        } catch (e) {
          console.error("[watch] Error processing fs-change event:", e);
        }
      });

      es.onerror = () => {
        // EventSource automatically retries connection
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (es) {
        es.close();
        es = null;
      }
    };
  }, [project, fetchProjectFiles, scheduleAutoCompile]);

  useEffect(() => {
    if (compilerSettings.mode !== "interval") return;
    const id = setInterval(() => {
      const proj = currentProject.current;
      const file = currentFile.current;
      const mf   = currentMainFile.current || file;
      if (!proj || !mf) return;
      const s = settingsRef.current;
      const relMf = mf.startsWith(`${proj}/`) ? mf.slice(proj.length + 1) : mf;
      const relFile = file && file.startsWith(`${proj}/`) ? file.slice(proj.length + 1) : file;
      const compileFile = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : relMf;
      compile(proj, compileFile, relFile ? [{ path: relFile, content: currentContent.current }] : []);
    }, compilerSettings.intervalSeconds * 1000);
    return () => clearInterval(id);
  }, [compile, compilerSettings.mode, compilerSettings.intervalSeconds]);

  // ── Manual compile (force, no debounce) ──────────────────────────────────
  const handleManualCompile = useCallback((cleanFirst = false) => {
    if (autoCompileTimer.current) clearTimeout(autoCompileTimer.current);
    const proj = currentProject.current;
    const mf   = currentMainFile.current || currentFile.current;
    const file = currentFile.current;
    if (!proj || !mf) return;
    const s = settingsRef.current;
    const relMf = mf.startsWith(`${proj}/`) ? mf.slice(proj.length + 1) : mf;
    const relFile = file && file.startsWith(`${proj}/`) ? file.slice(proj.length + 1) : file;
    const compileFile = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : relMf;
    compile(proj, compileFile, relFile ? [{ path: relFile, content: currentContent.current }] : [], cleanFirst);
  }, [compile]);

  const handleSyncProjectGit = useCallback(async () => {
    if (!project || syncingProject) return;
    setSyncingProject(true);
    try {
      const res = await fetch("/api/projects/sync", { method: "POST" });
      const data = await res.json();
      if (data.changed) {
        setTreeRefreshNonce((n) => n + 1);
        fetchProjectFiles(project);
      }
    } catch {}
    finally { setSyncingProject(false); }
  }, [project, syncingProject, fetchProjectFiles]);

  // ── Content change (every keystroke) ─────────────────────────────────────
  const handleContentChange = useCallback((content: string) => {
    currentContent.current = content;
    setLiveEditorValue(content);
    const active = currentFile.current;
    if (active) {
      const saved = savedContentsRef.current[active];
      const isDirty = saved !== undefined ? content !== saved : true;
      if (isDirty) {
        unsavedDraftsRef.current[active] = content;
      } else {
        delete unsavedDraftsRef.current[active];
      }
      setDirtyTabs((prev) => (prev[active] === isDirty ? prev : { ...prev, [active]: isDirty }));
    }
    scheduleAutoCompile();
    // Auto-save debounce — use ref so we don't capture a stale handleSaveFile
    const secs = settingsRef.current.autoSaveSeconds;
    if (secs > 0) {
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
      autoSaveTimer.current = setTimeout(() => {
        saveFileRef.current?.(content);
      }, secs * 1000);
    }
  }, [scheduleAutoCompile]);

  // ── Download ──────────────────────────────────────────────────────────────
  const handleDownload = useCallback(() => {
    if (!project || !mainFile || pdfKey === 0) return;
    const s = settingsRef.current;
    const relMf = mainFile.startsWith(`${project}/`) ? mainFile.slice(project.length + 1) : mainFile;
    const targetFile = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : relMf;

    const a = document.createElement("a");
    a.href = `/api/projects/${encodeURIComponent(project)}/pdf?mainFile=${encodeURIComponent(targetFile)}&download=1&t=${pdfKey}`;
    a.download = targetFile.replace(/\.tex$/, ".pdf").split("/").pop() || "document.pdf";
    a.click();
  }, [project, mainFile, pdfKey]);

  // ── Project select ────────────────────────────────────────────────────────
  const handleSelectProject = useCallback((name: string) => {
    flushPendingSettingsSave();
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    if (autoCompileTimer.current) clearTimeout(autoCompileTimer.current);
    setProject(name);
    setSelectedFile(null);
    setFileContent("");
    setLiveEditorValue("");
    setOpenTabs([]);
    setDirtyTabs({});
    unsavedDraftsRef.current = {};
    savedContentsRef.current = {};
    setSynctexHighlight(null);
    setSaveState("idle");
    setPendingDiff(null);
    fetch(`/api/projects/${encodeURIComponent(name)}/sync-workspace`, { method: "POST" }).catch(() => {});
  }, [flushPendingSettingsSave]);

  // ── File open ─────────────────────────────────────────────────────────────
  const handleSelectFile = useCallback(async (filePath: string) => {
    if (!project) return;
    if (autoCompileTimer.current) clearTimeout(autoCompileTimer.current);
    if (autoSaveTimer.current)    clearTimeout(autoSaveTimer.current);

    if (pendingDiffRef.current && pendingDiffRef.current.filePath !== filePath) {
      setPendingDiff(null);
    }
    setOpenTabs((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]));
    setSelectedFile(filePath);
    setMobileTab("editor");   // auto-navigate to editor on mobile

    if (isImageFile(filePath) || isPdfFile(filePath)) {
      setFileContent("");
      setLiveEditorValue("");
      currentContent.current = "";
      setFileLoading(false);
      return;
    }

    const s = settingsRef.current;
    const isRootMode = s.compileTarget === "root" && !!s.rootFile;
    if (filePath.endsWith(".tex") && !isRootMode) {
      setMainFile(filePath);
      currentMainFile.current = filePath;
    }

    // Restore in-memory unsaved draft immediately if tab has pending local edits
    const cachedDraft = unsavedDraftsRef.current[filePath];
    if (cachedDraft !== undefined) {
      setFileContent(cachedDraft);
      setLiveEditorValue(cachedDraft);
      currentContent.current = cachedDraft;
      setFileLoading(false);
      return;
    }

    setFileContent("");
    setLiveEditorValue("");
    currentContent.current = "";
    setFileLoading(true);

    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(project)}/file?path=${encodeURIComponent(filePath)}`
      );
      const data = await res.json();
      const content = data.ok ? (data.content ?? "") : "";
      savedContentsRef.current[filePath] = content;
      setFileContent(content);
      setLiveEditorValue(content);
      currentContent.current = content;

      // Only trigger an initial compile if no PDF has ever been compiled yet
      if (filePath.endsWith(".tex") && project && pdfKey === 0) {
        const target = isRootMode ? s.rootFile! : filePath;
        compile(project, target, [{ path: filePath, content }]);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setFileLoading(false);
    }
  }, [project, compile, pdfKey]);

  const handleCloseTab = useCallback((tabPath: string) => {
    delete unsavedDraftsRef.current[tabPath];
    setDirtyTabs((prev) => {
      const copy = { ...prev };
      delete copy[tabPath];
      return copy;
    });
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t !== tabPath);
      if (currentFile.current === tabPath) {
        const idx = prev.indexOf(tabPath);
        const fallback = next[Math.min(idx, next.length - 1)] || null;
        if (fallback) {
          setTimeout(() => handleSelectFile(fallback), 0);
        } else {
          setSelectedFile(null);
          setFileContent("");
          setLiveEditorValue("");
        }
      }
      return next;
    });
  }, [handleSelectFile]);

  // ── Save ──────────────────────────────────────────────────────────────────
  const handleSaveFile = useCallback(async (newContent: string) => {
    if (!project || !selectedFile) return;
    if (isImageFile(selectedFile) || isPdfFile(selectedFile)) return;
    setSaveState("saving");
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: selectedFile, content: newContent, message: `Edit ${selectedFile}` }),
      });
      const data = await res.json();
      if (data.ok) {
        savedContentsRef.current[selectedFile] = newContent;
        delete unsavedDraftsRef.current[selectedFile];
        setDirtyTabs((prev) => (prev[selectedFile] ? { ...prev, [selectedFile]: false } : prev));
        setFileContent(newContent);
        setLiveEditorValue(newContent);
        setSaveState("saved");
        setTimeout(() => setSaveState("idle"), 2000);
      } else {
        setSaveState("error");
        setTimeout(() => setSaveState("idle"), 3000);
      }
    } catch {
      setSaveState("error");
      setTimeout(() => setSaveState("idle"), 3000);
    }
  }, [project, selectedFile]);

  const submitDiffApproval = useCallback(async (action: "approve" | "reject", details?: any) => {
    try {
      await fetch("/api/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, callId: "pending-diff", details }),
      });
    } catch {}
  }, []);

  const handleAcceptDiffHunk = useCallback(async (committedContent: string, remainingModified: string) => {
    if (!project || !selectedFile) return;
    await handleSaveFile(committedContent);

    const { hunks: remainingHunks } = parseDiff(committedContent, remainingModified);
    if (remainingHunks.length === 0 || committedContent.trim() === remainingModified.trim()) {
      setPendingDiff(null);
      currentContent.current = committedContent;
      scheduleAutoCompile();
      submitDiffApproval("approve", { message: "All diff hunks accepted by user in Monaco editor." });
    } else {
      setPendingDiff({
        original: committedContent,
        modified: remainingModified,
        filePath: selectedFile,
      });
      currentContent.current = remainingModified;
      scheduleAutoCompile();
    }
  }, [project, selectedFile, handleSaveFile, scheduleAutoCompile, submitDiffApproval]);

  const handleRejectDiffHunk = useCallback((newEditorText: string) => {
    if (!selectedFile) return;
    const { hunks: remainingHunks } = parseDiff(fileContent, newEditorText);
    if (remainingHunks.length === 0 || fileContent.trim() === newEditorText.trim()) {
      setPendingDiff(null);
      currentContent.current = fileContent;
      scheduleAutoCompile();
      submitDiffApproval("reject", { message: "Diff hunks rejected by user in Monaco editor." });
    } else {
      setPendingDiff({
        original: fileContent,
        modified: newEditorText,
        filePath: selectedFile,
      });
      currentContent.current = newEditorText;
      scheduleAutoCompile();
    }
  }, [selectedFile, fileContent, scheduleAutoCompile, submitDiffApproval]);

  const handleAcceptAllDiffs = useCallback(async (acceptedContent: string) => {
    if (!project || !selectedFile) return;
    await handleSaveFile(acceptedContent);
    setPendingDiff(null);
    currentContent.current = acceptedContent;
    scheduleAutoCompile();
    submitDiffApproval("approve", { message: "User accepted diff hunks in Monaco editor." });
  }, [project, selectedFile, handleSaveFile, scheduleAutoCompile, submitDiffApproval]);

  const handleDiscardAllDiffs = useCallback(() => {
    setPendingDiff(null);
    currentContent.current = fileContent;
    scheduleAutoCompile();
    submitDiffApproval("reject", { message: "User discarded diff hunks in Monaco editor." });
  }, [fileContent, scheduleAutoCompile, submitDiffApproval]);

  useEffect(() => { saveFileRef.current = handleSaveFile; }, [handleSaveFile]);

  // ── Version restore ─────────────────────────────────────────────────────
  const handleRestore = useCallback(async (restoredContent: string, sha: string) => {
    if (!project || !selectedFile) return;
    // Save restored content to GitHub with a descriptive message
    setSaveState("saving");
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: selectedFile,
          content: restoredContent,
          message: `Revert to ${sha.slice(0, 7)} via Open Overleaf`,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        // Update baseline content and force Editor remount to show restored version
        setFileContent(restoredContent);
        currentContent.current = restoredContent;
        setEditorRestoreKey(k => k + 1);
        setShowHistory(false);
        setSaveState("saved");
        setTimeout(() => setSaveState("idle"), 2000);
      } else {
        setSaveState("error");
        setTimeout(() => setSaveState("idle"), 3000);
      }
    } catch {
      setSaveState("error");
      setTimeout(() => setSaveState("idle"), 3000);
    }
  }, [project, selectedFile]);

  const handleJumpToLocation = useCallback(async (targetFile: string | undefined, targetLine: number | undefined) => {
    const lineNum = targetLine && targetLine > 0 ? targetLine : 1;
    if (targetFile && project) {
      const cleaned = targetFile.replace(/^\.\//, "");
      if (cleaned !== selectedFile && projectFilesList.includes(cleaned)) {
        await handleSelectFile(cleaned);
      }
    }
    setJumpToLine({ line: lineNum, nonce: Date.now() });
    setMobileTab("editor");
  }, [project, selectedFile, projectFilesList, handleSelectFile]);

  const handleForwardSynctex = useCallback(async (line: number) => {
    if (!project || !selectedFile) return;
    const s = settingsRef.current;
    const rawMain = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : (mainFile || selectedFile);
    const relMain = rawMain.startsWith(`${project}/`) ? rawMain.slice(project.length + 1) : rawMain;
    try {
      const url = `/api/projects/${encodeURIComponent(project)}/synctex?mode=forward&file=${encodeURIComponent(selectedFile)}&line=${line}&mainFile=${encodeURIComponent(relMain)}`;
      const res = await fetch(url);
      const data = await res.json();
      if (res.ok && data.ok && data.page) {
        setSynctexHighlight({
          page: data.page,
          x: data.x ?? 0,
          y: data.y ?? 0,
          w: data.w ?? 100,
          h: data.h ?? 14,
          nonce: Date.now(),
        });
        setMobileTab("preview");
      }
    } catch {}
  }, [project, selectedFile, mainFile]);

  const handleInverseSynctex = useCallback(async (page: number, x: number, y: number) => {
    if (!project) return;
    const s = settingsRef.current;
    const rawMain = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : (mainFile || selectedFile || "main.tex");
    const relMain = rawMain.startsWith(`${project}/`) ? rawMain.slice(project.length + 1) : rawMain;
    try {
      const url = `/api/projects/${encodeURIComponent(project)}/synctex?mode=inverse&page=${page}&x=${x}&y=${y}&mainFile=${encodeURIComponent(relMain)}`;
      const res = await fetch(url);
      const data = await res.json();
      if (res.ok && data.ok && data.line) {
        await handleJumpToLocation(data.file, data.line);
      }
    } catch {}
  }, [project, mainFile, selectedFile, handleJumpToLocation]);

  const handleRunAudit = useCallback(async () => {
    if (!project) return;
    const s = settingsRef.current;
    const rawMain = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : (mainFile || "main.tex");
    const relMain = rawMain.startsWith(`${project}/`) ? rawMain.slice(project.length + 1) : rawMain;
    setAuditModal({ loading: true });
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/audit?mainFile=${encodeURIComponent(relMain)}`);
      const data = await res.json();
      setAuditModal({ loading: false, report: data });
    } catch (err: any) {
      setAuditModal({ loading: false, error: err.message });
    }
  }, [project, mainFile]);

  const handleCreateShareLink = useCallback(async (mode: "project" | "pdf" = "project") => {
    if (!project) return;
    const s = settingsRef.current;
    const rawMain = (s.compileTarget === "root" && s.rootFile) ? s.rootFile : (mainFile || "main.tex");
    const relMain = rawMain.startsWith(`${project}/`) ? rawMain.slice(project.length + 1) : rawMain;
    setShareModal({ loading: true, mode });
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, mainFile: relMain }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to generate share link");
      setShareModal({ loading: false, shareUrl: data.shareUrl, rawPdfUrl: data.rawPdfUrl, mode });
    } catch (err: any) {
      setShareModal({ loading: false, error: err.message, mode });
    }
  }, [project, mainFile]);

  const handleFetchDoi = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project || !citeModal.identifier.trim()) return;
    setCiteModal((prev) => ({ ...prev, loading: true, error: undefined, result: undefined }));
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/bibtex`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: citeModal.identifier.trim(), append: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Citation lookup failed");
      setCiteModal((prev) => ({ ...prev, loading: false, result: data }));
      setTreeRefreshNonce((n) => n + 1);
    } catch (err: any) {
      setCiteModal((prev) => ({ ...prev, loading: false, error: err.message }));
    }
  }, [project, citeModal.identifier]);

  const filename = selectedFile ? selectedFile.split("/").pop() : undefined;

  return (
    <div className="app-shell">
      {/* ── Titlebar ── */}
      <header className="app-titlebar">
        <div className="wordmark">
          <div className="wordmark-logo">Ω</div>
          <div className="wordmark-text">Open Overleaf</div>
          <span className="wordmark-tag" style={{ marginLeft: 4 }}>GitHub-backed LaTeX</span>
        </div>

        <div className="titlebar-center">
          <nav className="breadcrumb" aria-label="Navigation">
            {project ? (
              <>
                <div className="desktop-breadcrumb" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "50vw" }}>
                  <button
                    onClick={() => { flushPendingSettingsSave(); setProject(null); setSelectedFile(null); }}
                    style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: "var(--quill-tertiary)", fontSize: "0.8125rem", flexShrink: 0 }}
                  >
                    Projects
                  </button>
                  <span className="breadcrumb-sep" style={{ flexShrink: 0 }}>/</span>
                  <span className={selectedFile ? "" : "breadcrumb-active"} style={{ flexShrink: 0 }} title={project}>{project}</span>
                  {selectedFile && (
                    <>
                      <span className="breadcrumb-sep" style={{ flexShrink: 0 }}>/</span>
                      <span
                        className="breadcrumb-active mono"
                        title={selectedFile}
                        style={{
                          fontSize: "0.8125rem",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          minWidth: 0,
                        }}
                      >
                        {selectedFile.split("/").pop()}
                      </span>
                    </>
                  )}
                </div>
                <div className="mobile-breadcrumb" title={selectedFile || project}>
                  {selectedFile ? selectedFile.split("/").pop() : project}
                </div>
              </>
            ) : (
              <span>Projects</span>
            )}
          </nav>
        </div>

        <div className="titlebar-right">
          {project && (
            <button
              onClick={() => setShowTabletPreview((prev) => !prev)}
              className="icon-btn tablet-preview-toggle"
              title={showTabletPreview ? "Hide PDF Preview" : "Show PDF Preview"}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
          )}
          <ThemeToggle />
          <UserStatus />
        </div>
      </header>

      {/* ── Body — flex row with drag handles ── */}
      <div
        className="app-body"
        data-tab={mobileTab}
        style={{ display: "flex", gridTemplateColumns: undefined, position: "relative" }}
      >

        {/* ── Left rail ── */}
        <aside
          className="rail-panel"
          aria-label="File explorer"
          style={{ width: railWidth, flexShrink: 0 }}
        >
          {project ? (
            <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
              <div className="panel-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 6 }}>
                <button
                  className="btn-sm btn-ghost"
                  onClick={() => { flushPendingSettingsSave(); setProject(null); setSelectedFile(null); }}
                  style={{ fontSize: "0.8125rem", gap: 4, flexShrink: 0 }}
                >
                  ← Projects
                </button>
                <span
                  style={{
                    fontSize: "0.8125rem",
                    fontWeight: 600,
                    color: "var(--quill-secondary)",
                    fontFamily: "var(--font-mono)",
                    flex: 1,
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    textAlign: "right",
                    marginLeft: "auto",
                  }}
                  title={project}
                >
                  {project}
                </span>
                <button
                  className="icon-btn"
                  onClick={handleSyncProjectGit}
                  disabled={syncingProject}
                  title="Pull latest commits from GitHub"
                  style={{ flexShrink: 0 }}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"
                    style={syncingProject ? { animation: "spin 0.8s linear infinite" } : undefined}>
                    <path d="M2.5 8A5.5 5.5 0 1 1 8 13.5" />
                    <polyline points="2.5,4.5 2.5,8 6,8" />
                  </svg>
                </button>
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "5px 8px",
                  borderBottom: "1px solid var(--rule-faint)",
                  background: "rgba(255,255,255,0.01)",
                }}
              >
                <button
                  type="button"
                  className={`btn-sm ${railTab === "files" ? "btn-primary" : ""}`}
                  style={{ flex: 1, fontSize: "0.72rem", padding: "3px 6px" }}
                  onClick={() => setRailTab("files")}
                >
                  Files
                </button>
                <button
                  type="button"
                  className={`btn-sm ${railTab === "outline" ? "btn-primary" : ""}`}
                  style={{ flex: 1, fontSize: "0.72rem", padding: "3px 6px" }}
                  onClick={() => setRailTab("outline")}
                >
                  Outline
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Project Checkpoints & Redline Diff"
                  onClick={() => setShowProjectHistory(true)}
                  style={{ fontSize: "0.78rem", padding: "2px 6px" }}
                >
                  ◷
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Add Citation from DOI or arXiv ID"
                  onClick={() => setCiteModal({ open: true, identifier: "", loading: false })}
                  style={{ fontSize: "0.75rem", padding: "2px 6px" }}
                >
                  @
                </button>
              </div>
              <div className="panel-scroll" style={{ flex: 1, minHeight: 120, display: "flex", flexDirection: "column" }}>
                {railTab === "files" ? (
                  <ProjectTree
                    project={project}
                    selectedFile={selectedFile}
                    onSelect={handleSelectFile}
                    rootFile={compilerSettings.rootFile}
                    onSetRootFile={(p) => handleSettingsChange({ ...compilerSettings, rootFile: p, compileTarget: "root", rootManuallyCleared: false }, true)}
                    refreshTrigger={treeRefreshNonce}
                  />
                ) : (
                  <OutlineSearchPanel
                    project={project}
                    activeFile={selectedFile}
                    content={liveEditorValue}
                    onJumpToLocation={handleJumpToLocation}
                  />
                )}
              </div>

              {showCopilot && (
                <div style={{ height: `min(${copilotHeight}px, 60vh)`, flexShrink: 0, borderTop: "1px solid var(--rule-soft)", display: "flex", flexDirection: "column" }}>
                  <DragHandleRow onDrag={dragCopilot} />
                  <CopilotDrawer
                    isOpen={showCopilot}
                    onClose={() => setShowCopilot(false)}
                    activeFilePath={selectedFile || ""}
                    selectedText=""
                    fullFileContent={fileContent}
                    compileLog={compileLog}
                    errorCount={errorCount}
                    warningCount={warningCount}
                    projectFiles={projectFilesList}
                    getFileContent={async (fp) => {
                      if (fp === selectedFile) return fileContent;
                      if (fileCacheRef.current[fp] !== undefined) return fileCacheRef.current[fp];
                      if (!project) return "";
                      try {
                        const res = await fetch(
                          `/api/projects/${encodeURIComponent(project)}/file?path=${encodeURIComponent(fp)}`
                        );
                        const data = await res.json();
                        const content = data.ok ? (data.content ?? "") : "";
                        fileCacheRef.current[fp] = content;
                        return content;
                      } catch {
                        return "";
                      }
                    }}
                    onApplyCode={async (codeSnippet, isSelection, targetPath) => {
                      const filePath = targetPath || selectedFile || (projectFilesList[0] ?? "");
                      let originalContent = fileContent;

                      if (targetPath && targetPath !== selectedFile && project) {
                        setSelectedFile(targetPath);
                        setFileLoading(true);
                        try {
                          const res = await fetch(
                            `/api/projects/${encodeURIComponent(project)}/file?path=${encodeURIComponent(targetPath)}`
                          );
                          const data = await res.json();
                          originalContent = data.ok ? (data.content ?? "") : "";
                          setFileContent(originalContent);
                          currentContent.current = codeSnippet;
                        } catch (e) {
                          console.error(e);
                        } finally {
                          setFileLoading(false);
                        }
                      }

                      const targetModifiedContent = isSelection
                        ? codeSnippet
                        : mergePartialSnippet(originalContent, codeSnippet);

                      setPendingDiff({
                        original: originalContent,
                        modified: targetModifiedContent,
                        filePath: filePath,
                      });
                      currentContent.current = targetModifiedContent;
                      scheduleAutoCompile();
                    }}
                    projectName={project || undefined}
                    onRefreshTree={() => {
                      setTreeRefreshNonce((nonce) => nonce + 1);
                      if (project) {
                        fetch(`/api/projects/${encodeURIComponent(project)}/settings`)
                          .then((response) => response.json())
                          .then((data) => {
                            if (data.ok && data.settings) {
                              setCompilerSettings((previous) => ({ ...previous, ...data.settings }));
                              if (data.settings.mainFile) setMainFile(data.settings.mainFile);
                              localStorage.setItem(`${SETTINGS_KEY}-${project}`, JSON.stringify({ ...DEFAULT_SETTINGS, ...data.settings }));
                            }
                          })
                          .catch(() => {});
                      }
                    }}
                    onOpenFile={handleSelectFile}
                  />
                </div>
              )}
            </div>
          ) : (
            <ProjectsList onSelect={handleSelectProject} />
          )}
        </aside>

        {/* ── Drag: rail ↔ editor ── */}
        <DragHandle onDrag={dragRail} />

        {/* ── Editor ── */}
        <main className="editor-panel" aria-label="Code editor" style={{ flex: 1, minWidth: 0 }}>
          {project && openTabs.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 2,
                padding: "0 6px",
                height: 32,
                background: "var(--surface-panel, #161b22)",
                borderBottom: "1px solid var(--border-subtle, #2d333b)",
                overflowX: "auto",
                flexShrink: 0,
              }}
            >
              {openTabs.map((tabPath) => {
                const isActive = tabPath === selectedFile;
                const isTabDirty = Boolean(dirtyTabs[tabPath]);
                const shortName = tabPath.split("/").pop() || tabPath;
                return (
                  <div
                    key={tabPath}
                    onClick={() => handleSelectFile(tabPath)}
                    title={tabPath}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 9px",
                      fontSize: "0.75rem",
                      fontFamily: "var(--font-mono)",
                      borderRadius: "4px 4px 0 0",
                      background: isActive ? "var(--surface-canvas, #0d1117)" : "transparent",
                      color: isActive ? "var(--quill-primary)" : "var(--quill-muted)",
                      borderBottom: isActive ? "2px solid var(--lamp, #c8a96e)" : "2px solid transparent",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    <span>{shortName}</span>
                    {isTabDirty && (
                      <span title="Unsaved changes" style={{ color: "var(--lamp, #c8a96e)", fontSize: "0.65rem" }}>●</span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseTab(tabPath);
                      }}
                      title="Close tab"
                      style={{
                        background: "none",
                        border: "none",
                        color: "inherit",
                        opacity: 0.6,
                        cursor: "pointer",
                        padding: "0 2px",
                        fontSize: "0.72rem",
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
              {selectedFile && isMermaidFile(selectedFile) && (
                <button
                  type="button"
                  className={`btn-sm ${mermaidSplit ? "btn-primary" : ""}`}
                  style={{ marginLeft: "auto", fontSize: "0.7rem", padding: "2px 8px", flexShrink: 0 }}
                  onClick={() => setMermaidSplit((v) => !v)}
                >
                  {mermaidSplit ? "Hide Diagram" : "Show Diagram"}
                </button>
              )}
            </div>
          )}

          {fileLoading ? (
            <div className="editor-empty" style={{ flex: 1 }}>
              <span className="serif editor-empty-glyph loading-pulse" style={{ fontSize: "0.9375rem" }}>…</span>
              <p className="editor-empty-label">Loading file</p>
            </div>
          ) : selectedFile ? (
            (isImageFile(selectedFile) || isPdfFile(selectedFile)) && project ? (
              <BinaryFileViewer
                key={selectedFile}
                project={project}
                filePath={selectedFile}
              />
            ) : isMermaidFile(selectedFile) && mermaidSplit ? (
              <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0 }}>
                <div style={{ minWidth: 0, minHeight: 0, borderRight: "1px solid var(--border-subtle, #2d333b)" }}>
                  <Editor
                    key={`${selectedFile}-${editorRestoreKey}`}
                    content={fileContent}
                    onSave={handleSaveFile}
                    onContentChange={handleContentChange}
                    filename={filename}
                    project={project ?? undefined}
                    filePath={selectedFile ?? undefined}
                    pendingDiff={pendingDiff}
                    jumpToLine={jumpToLine}
                  />
                </div>
                <div style={{ minWidth: 0, minHeight: 0, padding: 8, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                  <MermaidViewer
                    code={liveEditorValue}
                    project={project ?? undefined}
                    sourceFilePath={selectedFile}
                    onAssetCreated={() => setTreeRefreshNonce((n) => n + 1)}
                  />
                </div>
              </div>
            ) : (
              <Editor
                key={`${selectedFile}-${editorRestoreKey}`}
                content={fileContent}
                onSave={handleSaveFile}
                onContentChange={handleContentChange}
                filename={filename}
                project={project ?? undefined}
                filePath={selectedFile ?? undefined}
                pendingDiff={pendingDiff}
                jumpToLine={jumpToLine}
                onForwardSync={handleForwardSynctex}
                onAssetUploaded={() => setTreeRefreshNonce((n) => n + 1)}
                onAcceptDiffHunk={handleAcceptDiffHunk}
                onRejectDiffHunk={handleRejectDiffHunk}
                onAcceptAllDiffs={handleAcceptAllDiffs}
                onDiscardAllDiffs={handleDiscardAllDiffs}
              />
            )
          ) : (
            <div className="editor-empty" style={{ flex: 1 }}>
              <span className="serif editor-empty-glyph" style={{ fontSize: "0.9375rem", color: "var(--rule-emphasis)", fontStyle: "italic" }}>
                {project ? "λ" : "Ω"}
              </span>
              <p className="editor-empty-label" style={{ maxWidth: 260 }}>
                {project
                  ? "Select a file from the explorer to start editing."
                  : "Select a project from the left panel."}
              </p>
              {!project && (
                <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap", justifyContent: "center" }}>
                  <span className="chip chip-neutral">Monaco</span>
                  <span className="chip chip-neutral">Live compile</span>
                  <span className="chip chip-neutral">TexLab LSP</span>
                  <span className="chip chip-neutral">PDF preview</span>
                </div>
              )}
            </div>
          )}

          {/* Status bar */}
          <div className="status-bar">
            <div className="status-left" style={{ minWidth: 0, flex: 1 }}>
              <span className="status-item mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }} title={selectedFile ?? undefined}>
                {selectedFile ?? "Open Overleaf v0.1"}
              </span>
              {mainFile && (
                <span className="status-item" style={{ color: "var(--quill-muted)", fontSize: "0.6875rem", flexShrink: 0 }}>
                  ⌖ {mainFile.split("/").pop()}
                </span>
              )}
            </div>
            <div className="status-right">
              {selectedFile && (
                <button
                  title="View version history"
                  onClick={() => setShowHistory(h => !h)}
                  style={{
                    background: "none", border: "none", cursor: "pointer", padding: "0 4px",
                    color: showHistory ? "var(--lamp)" : "var(--quill-muted)",
                    fontSize: "0.6875rem", fontFamily: "var(--font-ui)",
                    display: "flex", alignItems: "center", gap: 3,
                    transition: "color 0.15s",
                  }}
                >
                  ◷ History
                </button>
              )}
              {project && (
                <button
                  title="Open AI Copilot"
                  onClick={() => setShowCopilot(c => !c)}
                  style={{
                    background: "none", border: "none", cursor: "pointer", padding: "0 4px",
                    color: showCopilot ? "var(--lamp)" : "var(--quill-muted)",
                    fontSize: "0.6875rem", fontFamily: "var(--font-ui)",
                    display: "flex", alignItems: "center", gap: 3,
                    transition: "color 0.15s",
                  }}
                >
                  ✨ Copilot
                </button>
              )}
              <span className="status-item" style={{
                color: saveState === "saved" ? "var(--ink-success)"
                  : saveState === "saving"   ? "var(--lamp)"
                  : saveState === "error"    ? "var(--ink-danger)"
                  : "var(--quill-muted)"
              }}>
                {saveState === "saving" ? "⟳ Saving…"
                  : saveState === "saved"  ? "✓ Saved"
                  : saveState === "error"  ? "✗ Save failed"
                  : "UTF-8"}
              </span>
            </div>
          </div>

        </main>

        {/* ── Drag: editor ↔ preview ── */}
        <DragHandle onDrag={dragPreview} />

        {/* ── PDF Preview ── */}
        <PdfPanel
          project={project}
          mainFile={mainFile}
          pdfKey={pdfKey}
          compileState={compileState}
          compileLog={compileLog}
          resolvedEngine={resolvedEngine}
          diagnostics={diagnostics}
          errorCount={errorCount}
          warningCount={warningCount}
          onManualCompile={handleManualCompile}
          onStopCompile={handleStopCompile}
          onClearCache={handleClearCache}
          onDownload={handleDownload}
          onJumpToLocation={handleJumpToLocation}
          highlightBox={synctexHighlight}
          onInverseSynctex={handleInverseSynctex}
          onShareProject={() => handleCreateShareLink("project")}
          onRunAudit={handleRunAudit}
          texFiles={projectFilesList.filter((f) => /\.tex$/i.test(f))}
          width={previewWidth}
          settings={compilerSettings}
          settingsSaveState={settingsSaveState}
          onSettingsChange={handleSettingsChange}
          isVisibleOnTablet={showTabletPreview}
        />

        {showProjectHistory && project && (
          <ProjectHistoryModal
            project={project}
            activeFile={selectedFile}
            mainFile={mainFile || "main.tex"}
            onClose={() => setShowProjectHistory(false)}
            onRestored={() => {
              setTreeRefreshNonce((n) => n + 1);
              if (selectedFile) handleSelectFile(selectedFile);
              setEditorRestoreKey((k) => k + 1);
            }}
          />
        )}

        {shareModal && project && (
          <div style={{ position: "fixed", inset: 0, zIndex: 90, background: "rgba(0,0,0,0.6)", display: "grid", placeItems: "center", padding: 16 }} onClick={() => setShareModal(null)}>
            <div style={{ width: "min(520px, 95vw)", background: "var(--surface-panel, #161b22)", border: "1px solid var(--border-subtle, #30363d)", borderRadius: 10, padding: 20 }} onClick={(e) => e.stopPropagation()}>
              <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>Read-Only Share Link — {project}</h3>
              {shareModal.loading ? (
                <p style={{ color: "var(--quill-muted)", fontSize: "0.85rem" }}>Generating signed link…</p>
              ) : shareModal.error ? (
                <p style={{ color: "#f87171", fontSize: "0.85rem" }}>{shareModal.error}</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className={`btn-sm ${shareModal.mode === "project" ? "btn-primary" : ""}`} onClick={() => handleCreateShareLink("project")}>Source + PDF</button>
                    <button type="button" className={`btn-sm ${shareModal.mode === "pdf" ? "btn-primary" : ""}`} onClick={() => handleCreateShareLink("pdf")}>PDF Only</button>
                  </div>
                  <input readOnly value={shareModal.shareUrl || ""} style={{ width: "100%", padding: "6px 8px", borderRadius: 6, background: "var(--surface-input, #0d1117)", border: "1px solid var(--border-subtle)", color: "var(--quill)", fontFamily: "var(--font-mono)", fontSize: "0.78rem", boxSizing: "border-box" }} />
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                    <button type="button" className="btn-sm btn-primary" onClick={() => navigator.clipboard.writeText(shareModal.shareUrl || "").catch(() => {})}>Copy URL</button>
                    {shareModal.shareUrl && <a href={shareModal.shareUrl} target="_blank" rel="noreferrer" className="btn-sm" style={{ textDecoration: "none" }}>Open ↗</a>}
                    <button type="button" className="btn-sm" onClick={() => setShareModal(null)}>Close</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {auditModal && project && (
          <div style={{ position: "fixed", inset: 0, zIndex: 90, background: "rgba(0,0,0,0.6)", display: "grid", placeItems: "center", padding: 16 }} onClick={() => setAuditModal(null)}>
            <div style={{ width: "min(620px, 95vw)", maxHeight: "82vh", overflowY: "auto", background: "var(--surface-panel, #161b22)", border: "1px solid var(--border-subtle, #30363d)", borderRadius: 10, padding: 20 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <h3 style={{ margin: 0, fontSize: "0.95rem" }}>Pre-flight Project Audit — {project}</h3>
                <button type="button" className="btn-sm" onClick={() => setAuditModal(null)}>✕ Close</button>
              </div>
              {auditModal.loading ? (
                <p style={{ color: "var(--quill-muted)", fontSize: "0.85rem" }}>Auditing LaTeX sources, references, and assets…</p>
              ) : auditModal.error ? (
                <p style={{ color: "#f87171", fontSize: "0.85rem" }}>{auditModal.error}</p>
              ) : auditModal.report && (
                <div style={{ fontSize: "0.82rem", display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ padding: "8px 10px", borderRadius: 6, background: auditModal.report.ok ? "rgba(46,160,67,0.14)" : "rgba(235,87,87,0.12)", color: auditModal.report.ok ? "#4ade80" : "#f87171" }}>
                    {auditModal.report.summary}
                  </div>
                  <div>Labels: <strong>{auditModal.report.definedLabelsCount}</strong> · Bib keys: <strong>{auditModal.report.definedBibKeysCount}</strong> · Overfull boxes: <strong>{auditModal.report.overfullBoxCount}</strong></div>
                  {auditModal.report.missingAssets?.length > 0 && (
                    <div>
                      <strong>Missing Assets / Inputs:</strong>
                      <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
                        {auditModal.report.missingAssets.map((a: any, i: number) => (
                          <li key={i}><code>{a.file}:{a.line}</code> ({a.kind}): <code>{a.target}</code></li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {auditModal.report.undefinedCitations?.length > 0 && (
                    <div><strong>Undefined Citations:</strong> <code>{auditModal.report.undefinedCitations.join(", ")}</code></div>
                  )}
                  {auditModal.report.undefinedReferences?.length > 0 && (
                    <div><strong>Undefined References:</strong> <code>{auditModal.report.undefinedReferences.join(", ")}</code></div>
                  )}
                  {auditModal.report.unusedBibKeys?.length > 0 && (
                    <div><strong>Unused .bib Keys:</strong> <code>{auditModal.report.unusedBibKeys.join(", ")}</code></div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {citeModal.open && project && (
          <div style={{ position: "fixed", inset: 0, zIndex: 90, background: "rgba(0,0,0,0.6)", display: "grid", placeItems: "center", padding: 16 }} onClick={() => setCiteModal({ open: false, identifier: "", loading: false })}>
            <div style={{ width: "min(520px, 95vw)", background: "var(--surface-panel, #161b22)", border: "1px solid var(--border-subtle, #30363d)", borderRadius: 10, padding: 20 }} onClick={(e) => e.stopPropagation()}>
              <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>Add Citation from DOI or arXiv</h3>
              <form onSubmit={handleFetchDoi} style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                <input
                  type="text"
                  autoFocus
                  placeholder="10.1145/... or arXiv:2301.00001"
                  value={citeModal.identifier}
                  onChange={(e) => setCiteModal((p) => ({ ...p, identifier: e.target.value }))}
                  style={{ flex: 1, padding: "6px 10px", borderRadius: 6, border: "1px solid var(--border-subtle)", background: "var(--surface-input, #0d1117)", color: "var(--quill)", fontSize: "0.82rem" }}
                />
                <button type="submit" className="btn-sm btn-primary" disabled={citeModal.loading}>
                  {citeModal.loading ? "Fetching…" : "Add to .bib"}
                </button>
              </form>
              {citeModal.error && <div style={{ color: "#f87171", fontSize: "0.8rem", marginBottom: 8 }}>{citeModal.error}</div>}
              {citeModal.result && (
                <div style={{ fontSize: "0.78rem", display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ color: "#4ade80" }}>
                    {citeModal.result.added ? `Appended to ${citeModal.result.bibFile}` : `Already in ${citeModal.result.bibFile}`}: <code>{citeModal.result.citeCommand}</code>
                    <button type="button" className="btn-sm" style={{ marginLeft: 8 }} onClick={() => navigator.clipboard.writeText(citeModal.result.citeCommand).catch(() => {})}>Copy \cite</button>
                  </div>
                  <pre style={{ margin: 0, padding: 10, borderRadius: 6, background: "#0d1117", border: "1px solid var(--border-subtle)", overflowX: "auto", maxHeight: 180 }}>
                    {citeModal.result.bibtex}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Version history overlay — covers full body for wide diff view ── */}
        {showHistory && selectedFile && project && (
          <VersionHistory
            project={project}
            filePath={selectedFile}
            mainFile={mainFile}
            currentContent={fileContent}
            currentPdfSrc={
              project && mainFile && pdfKey > 0
                ? `/api/projects/${encodeURIComponent(project)}/pdf?mainFile=${encodeURIComponent(mainFile)}&t=${pdfKey}#pagemode=none&navpanes=0`
                : null
            }
            engine={compilerSettings.engine}
            onRestore={handleRestore}
            onClose={() => setShowHistory(false)}
          />
        )}


      </div>

      {/* ── Mobile navigation bar ── */}
      <nav className="mobile-nav" aria-label="Mobile navigation">
        <button
          className={`mobile-nav-btn${mobileTab === "files" ? " active" : ""}`}
          onClick={() => setMobileTab("files")}
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
            <path d="M3 4h4l2 2h8v11H3z"/>
          </svg>
          Files
        </button>
        <button
          className={`mobile-nav-btn${mobileTab === "editor" ? " active" : ""}`}
          onClick={() => setMobileTab("editor")}
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
            <polyline points="4,6 8,10 4,14"/>
            <line x1="10" y1="14" x2="16" y2="14"/>
          </svg>
          Editor
        </button>
        <button
          className={`mobile-nav-btn${mobileTab === "preview" ? " active" : ""}`}
          onClick={() => { setMobileTab("preview"); }}
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
            <rect x="3" y="2" width="14" height="18" rx="1"/>
            <line x1="6" y1="7"  x2="14" y2="7"/>
            <line x1="6" y1="10" x2="14" y2="10"/>
            <line x1="6" y1="13" x2="10" y2="13"/>
          </svg>
          Preview
        </button>
      </nav>
    </div>
  );
}
