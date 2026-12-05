"use client";

import React, { useEffect, useId, useState } from "react";

interface MermaidViewerProps {
  code: string;
  project?: string;
  sourceFilePath?: string;
  theme?: "dark" | "light";
  compact?: boolean;
  onAssetCreated?: (path: string, latexSnippet: string) => void;
}

let mermaidLoaderPromise: Promise<any> | null = null;

function loadMermaidLibrary(): Promise<any> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Mermaid only runs in browser"));
  }
  const win = window as any;
  if (win.mermaid) {
    return Promise.resolve(win.mermaid);
  }
  if (mermaidLoaderPromise) {
    return mermaidLoaderPromise;
  }

  mermaidLoaderPromise = new Promise((resolve, reject) => {
    const loadScript = (src: string, onFail: () => void) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => {
        if ((window as any).mermaid) {
          resolve((window as any).mermaid);
        } else {
          onFail();
        }
      };
      script.onerror = onFail;
      document.head.appendChild(script);
    };

    // Prefer self-hosted bundle when present (Docker build), fall back to jsDelivr CDN
    loadScript("/mermaid/mermaid.min.js", () => {
      loadScript("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js", () => {
        mermaidLoaderPromise = null;
        reject(new Error("Could not load Mermaid runtime"));
      });
    });
  });

  return mermaidLoaderPromise;
}

/**
 * Interactive Mermaid diagram renderer with theme awareness, zoom, raw source toggle,
 * and one-click export to LaTeX-ready PDF/PNG figures via /api/projects/[name]/convert-svg.
 */
export default function MermaidViewer({
  code,
  project,
  sourceFilePath,
  theme = "dark",
  compact = false,
  onAssetCreated,
}: MermaidViewerProps) {
  const reactId = useId().replace(/[:]/g, "_");
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [zoom, setZoom] = useState(1.0);
  const [exporting, setExporting] = useState<"pdf" | "png" | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [latexSnippet, setLatexSnippet] = useState<string | null>(null);
  const [copiedSvg, setCopiedSvg] = useState(false);

  useEffect(() => {
    let active = true;
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg("");
      setError(null);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const mermaid = await loadMermaidLibrary();
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: theme === "light" ? "default" : "dark",
          fontFamily: "Inter, system-ui, sans-serif",
        });
        const renderId = `mmd_${reactId}_${Date.now()}`;
        const result = await mermaid.render(renderId, trimmed);
        if (!active) return;
        setSvg(result.svg || "");
        setError(null);
      } catch (err: any) {
        if (!active) return;
        setError(err?.message || "Invalid Mermaid diagram syntax");
      }
    }, 220);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [code, theme, reactId]);

  const handleExportFigure = async (format: "pdf" | "png") => {
    if (!project || !svg) return;
    setExporting(format);
    setExportStatus(null);
    try {
      const baseName = (sourceFilePath || "diagram")
        .split("/")
        .pop()!
        .replace(/\.(mmd|mermaid|tex|md)$/i, "")
        .replace(/[^a-zA-Z0-9_-]/g, "_") || "diagram";
      const outputPath = `figures/${baseName}.${format}`;

      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/convert-svg`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ svgContent: svg, outputPath, format }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Conversion failed");
      }
      setLatexSnippet(data.latexSnippet);
      setExportStatus(`Saved ${data.path}`);
      onAssetCreated?.(data.path, data.latexSnippet);
    } catch (err: any) {
      setExportStatus(`Error: ${err.message}`);
    } finally {
      setExporting(null);
    }
  };

  const handleCopySvg = async () => {
    if (!svg) return;
    try {
      await navigator.clipboard.writeText(svg);
      setCopiedSvg(true);
      setTimeout(() => setCopiedSvg(false), 1800);
    } catch {}
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        border: "1px solid var(--border-subtle, #2d333b)",
        borderRadius: 8,
        background: theme === "light" ? "#f8fafc" : "#0d1117",
        overflow: "hidden",
        height: compact ? "auto" : "100%",
        margin: compact ? "8px 0" : 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "6px 10px",
          borderBottom: "1px solid var(--border-subtle, #2d333b)",
          background: "var(--surface-panel, #161b22)",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ fontSize: "0.72rem", fontWeight: 600, color: "#38bdf8", letterSpacing: "0.04em" }}>
            MERMAID
          </span>
          <button
            type="button"
            onClick={() => setShowRaw((v) => !v)}
            className="btn-sm"
            style={{ fontSize: "0.72rem", padding: "2px 8px" }}
          >
            {showRaw ? "Diagram" : "Source"}
          </button>
          {!showRaw && (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className="btn-sm"
                style={{ fontSize: "0.72rem", padding: "2px 6px" }}
                onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.15).toFixed(2)))}
                title="Zoom Out"
              >
                -
              </button>
              <span style={{ fontSize: "0.72rem", color: "var(--quill-muted, #8b949e)", minWidth: 38, textAlign: "center" }}>
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="btn-sm"
                style={{ fontSize: "0.72rem", padding: "2px 6px" }}
                onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.15).toFixed(2)))}
                title="Zoom In"
              >
                +
              </button>
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {svg && (
            <button
              type="button"
              className="btn-sm"
              style={{ fontSize: "0.72rem", padding: "2px 8px" }}
              onClick={handleCopySvg}
            >
              {copiedSvg ? "✓ SVG" : "Copy SVG"}
            </button>
          )}
          {project && svg && (
            <>
              <button
                type="button"
                className="btn-sm btn-primary"
                style={{ fontSize: "0.72rem", padding: "2px 8px" }}
                disabled={exporting !== null}
                onClick={() => handleExportFigure("pdf")}
                title="Convert diagram to vector PDF under figures/ for \\includegraphics"
              >
                {exporting === "pdf" ? "Saving…" : "Save PDF Fig"}
              </button>
              <button
                type="button"
                className="btn-sm"
                style={{ fontSize: "0.72rem", padding: "2px 8px" }}
                disabled={exporting !== null}
                onClick={() => handleExportFigure("png")}
                title="Convert diagram to high-DPI PNG under figures/"
              >
                {exporting === "png" ? "Saving…" : "Save PNG"}
              </button>
            </>
          )}
        </div>
      </div>

      {exportStatus && (
        <div
          style={{
            padding: "5px 10px",
            fontSize: "0.74rem",
            background: exportStatus.startsWith("Error") ? "rgba(235,87,87,0.12)" : "rgba(46,160,67,0.14)",
            color: exportStatus.startsWith("Error") ? "#f87171" : "#4ade80",
            borderBottom: "1px solid var(--border-subtle, #2d333b)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span>{exportStatus}</span>
          {latexSnippet && (
            <button
              type="button"
              className="btn-sm"
              style={{ fontSize: "0.7rem", padding: "1px 6px" }}
              onClick={() => navigator.clipboard.writeText(latexSnippet).catch(() => {})}
            >
              Copy \includegraphics
            </button>
          )}
        </div>
      )}

      <div
        style={{
          flex: 1,
          minHeight: compact ? 140 : 240,
          overflow: "auto",
          padding: 16,
          display: "flex",
          justifyContent: "center",
          alignItems: showRaw || error ? "stretch" : "center",
        }}
      >
        {showRaw ? (
          <pre
            style={{
              margin: 0,
              width: "100%",
              fontSize: "0.8rem",
              fontFamily: "var(--font-mono, monospace)",
              color: theme === "light" ? "#1e293b" : "#e6edf3",
              whiteSpace: "pre-wrap",
            }}
          >
            {code}
          </pre>
        ) : error ? (
          <div
            style={{
              width: "100%",
              padding: 12,
              borderRadius: 6,
              background: "rgba(235,87,87,0.1)",
              border: "1px solid rgba(235,87,87,0.3)",
              color: "#f87171",
              fontSize: "0.8rem",
              fontFamily: "var(--font-mono, monospace)",
              whiteSpace: "pre-wrap",
            }}
          >
            Mermaid syntax error: {error}
          </div>
        ) : svg ? (
          <div
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: "center top",
              transition: "transform 120ms ease",
              maxWidth: "100%",
            }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : (
          <div style={{ fontSize: "0.8rem", color: "var(--quill-muted, #8b949e)" }}>
            Rendering Mermaid diagram…
          </div>
        )}
      </div>
    </div>
  );
}
