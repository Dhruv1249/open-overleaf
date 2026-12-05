"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";

export interface SynctexHighlightBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  nonce: number;
}

export interface PdfJsViewerProps {
  pdfUrl: string;
  pdfKey: number;
  highlightBox?: SynctexHighlightBox | null;
  onDoubleClickPoint?: (page: number, xPt: number, yPt: number) => void;
  darkModePdf?: boolean;
  onToggleDarkModePdf?: () => void;
  headerRightExtra?: React.ReactNode;
}

interface SearchHit {
  pageNum: number;
}

function loadPdfJs(): Promise<any> {
  const win = window as any;
  if (win.pdfjsLib) {
    return Promise.resolve(win.pdfjsLib);
  }

  return new Promise((resolve, reject) => {
    const tryCdn = () => {
      const cdnScript = document.createElement("script");
      cdnScript.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
      cdnScript.async = true;
      cdnScript.onload = () => {
        const lib = (window as any).pdfjsLib;
        if (lib) {
          lib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
          resolve(lib);
        } else {
          reject(new Error("Failed to initialize PDF.js from CDN"));
        }
      };
      cdnScript.onerror = () => reject(new Error("Failed to load PDF.js"));
      document.head.appendChild(cdnScript);
    };

    const localScript = document.createElement("script");
    localScript.src = "/pdfjs/pdf.min.js";
    localScript.async = true;
    localScript.onload = () => {
      const lib = (window as any).pdfjsLib;
      if (lib) {
        lib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.js";
        resolve(lib);
      } else {
        tryCdn();
      }
    };
    localScript.onerror = () => tryCdn();
    document.head.appendChild(localScript);
  });
}

interface PageCanvasProps {
  pageNum: number;
  numPages: number;
  onMount: (
    pageNum: number,
    canvas: HTMLCanvasElement | null,
    wrapper: HTMLDivElement | null,
    textLayer: HTMLDivElement | null
  ) => void;
  highlightStyle?: React.CSSProperties | null;
  darkModePdf?: boolean;
  onDoubleClick?: (pageNum: number, e: React.MouseEvent<HTMLDivElement>) => void;
}

function PageCanvas({
  pageNum,
  numPages,
  onMount,
  highlightStyle,
  darkModePdf,
  onDoubleClick,
}: PageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onMount(pageNum, canvasRef.current, wrapperRef.current, textLayerRef.current);
    return () => {
      onMount(pageNum, null, null, null);
    };
  }, [pageNum, onMount]);

  return (
    <div
      ref={wrapperRef}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        position: "relative",
      }}
    >
      {numPages > 1 && (
        <div
          style={{
            fontSize: "0.6875rem",
            fontFamily: "var(--font-mono, monospace)",
            color: "var(--quill-tertiary, #6e7681)",
            marginBottom: 4,
          }}
        >
          Page {pageNum} of {numPages}
        </div>
      )}
      <div
        onDoubleClick={(e) => onDoubleClick?.(pageNum, e)}
        title={onDoubleClick ? "Select text or double-click to jump to LaTeX source (SyncTeX)" : undefined}
        style={{
          position: "relative",
          display: "inline-block",
          boxShadow: "0 2px 10px rgba(0, 0, 0, 0.35)",
          borderRadius: 2,
          overflow: "hidden",
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            display: "block",
            background: "#ffffff",
            filter: darkModePdf ? "invert(0.9) hue-rotate(180deg)" : "none",
            transition: "filter 160ms ease",
          }}
        />
        <div
          ref={textLayerRef}
          className="oo-pdf-text-layer"
        />
        {highlightStyle && (
          <div
            style={{
              position: "absolute",
              pointerEvents: "none",
              background: "rgba(250, 204, 21, 0.32)",
              border: "2px solid rgba(234, 179, 8, 0.85)",
              borderRadius: 3,
              boxShadow: "0 0 12px rgba(250, 204, 21, 0.45)",
              zIndex: 5,
              ...highlightStyle,
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Unified PDF.js viewer with HiDPI rendering, selectable text layer, Ctrl+F text search,
 * 1-Up / 2-Up spread toggle, page jump, zoom, dark-invert mode, and bidirectional SyncTeX.
 */
export default function PdfJsViewer({
  pdfUrl,
  pdfKey,
  highlightBox,
  onDoubleClickPoint,
  darkModePdf = false,
  onToggleDarkModePdf,
  headerRightExtra,
}: PdfJsViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [pageInput, setPageInput] = useState<string>("1");
  const [scaleMultiplier, setScaleMultiplier] = useState<number>(1.0);
  const [spreadMode, setSpreadMode] = useState<"single" | "double">("single");
  const [activeHighlight, setActiveHighlight] = useState<SynctexHighlightBox | null>(null);
  const [pageScales, setPageScales] = useState<Record<number, { scale: number; ptWidth: number; ptHeight: number }>>({});

  // PDF text search state
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [findIndex, setFindIndex] = useState(0);

  const pdfjsLibRef = useRef<any>(null);
  const pdfDocRef = useRef<any>(null);
  const renderTasksRef = useRef<{ [pageIndex: number]: any }>({});
  const canvasRefs = useRef<{ [pageIndex: number]: HTMLCanvasElement | null }>({});
  const wrapperRefs = useRef<{ [pageIndex: number]: HTMLDivElement | null }>({});
  const textLayerRefs = useRef<{ [pageIndex: number]: HTMLDivElement | null }>({});
  const findInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let isCancelled = false;
    setLoading(true);
    setError(null);

    Object.values(renderTasksRef.current).forEach((task) => {
      try {
        task?.cancel();
      } catch {}
    });
    renderTasksRef.current = {};

    loadPdfJs()
      .then((pdfjs) => {
        if (isCancelled) return null;
        pdfjsLibRef.current = pdfjs;
        const loadingTask = pdfjs.getDocument({
          url: pdfUrl,
          withCredentials: true,
          cMapUrl: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/cmaps/",
          cMapPacked: true,
        });
        return loadingTask.promise;
      })
      .then((doc) => {
        if (isCancelled || !doc) return;
        if (pdfDocRef.current) {
          try {
            pdfDocRef.current.destroy();
          } catch {}
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
        setPageInput("1");
        setLoading(false);
      })
      .catch((err: any) => {
        if (isCancelled) return;
        setError(err.message || "Failed to render PDF preview");
        setLoading(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [pdfUrl, pdfKey]);

  const highlightTextLayerMatches = useCallback((textLayer: HTMLDivElement | null, query: string) => {
    if (!textLayer) return;
    const needle = query.trim().toLowerCase();
    const spans = textLayer.querySelectorAll("span");
    spans.forEach((span) => {
      const el = span as HTMLElement;
      const txt = (el.textContent || "").toLowerCase();
      if (needle && txt.includes(needle)) {
        el.style.background = "rgba(250, 204, 21, 0.42)";
        el.style.borderRadius = "2px";
      } else {
        el.style.background = "transparent";
      }
    });
  }, []);

  const renderPage = useCallback(
    async (pageNumber: number, canvas: HTMLCanvasElement) => {
      const doc = pdfDocRef.current;
      if (!doc || !canvas || !containerRef.current) return;

      if (renderTasksRef.current[pageNumber]) {
        try {
          renderTasksRef.current[pageNumber].cancel();
        } catch {}
        delete renderTasksRef.current[pageNumber];
      }

      try {
        const page = await doc.getPage(pageNumber);
        const containerWidth = containerRef.current.clientWidth || window.innerWidth;
        const unscaledViewport = page.getViewport({ scale: 1.0 });

        const cols = spreadMode === "double" ? 2 : 1;
        const availableWidth = Math.max((containerWidth - (cols === 2 ? 56 : 36)) / cols, 220);
        const fitScale = availableWidth / unscaledViewport.width;
        const targetScale = fitScale * scaleMultiplier;

        const viewport = page.getViewport({ scale: targetScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 3);

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        setPageScales((prev) => ({
          ...prev,
          [pageNumber]: {
            scale: targetScale,
            ptWidth: unscaledViewport.width,
            ptHeight: unscaledViewport.height,
          },
        }));

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const renderTask = page.render({ canvasContext: ctx, viewport });
        renderTasksRef.current[pageNumber] = renderTask;
        await renderTask.promise;
        delete renderTasksRef.current[pageNumber];

        const textLayer = textLayerRefs.current[pageNumber];
        const pdfjs = pdfjsLibRef.current;
        if (textLayer && pdfjs && typeof pdfjs.renderTextLayer === "function") {
          textLayer.innerHTML = "";
          textLayer.style.width = `${Math.floor(viewport.width)}px`;
          textLayer.style.height = `${Math.floor(viewport.height)}px`;
          textLayer.style.setProperty("--scale-factor", String(viewport.scale));
          const textContent = await page.getTextContent();
          const tTask = pdfjs.renderTextLayer({
            textContentSource: textContent,
            container: textLayer,
            viewport,
            textDivs: [],
          });
          if (tTask?.promise) await tTask.promise;
          if (findQuery.trim()) {
            highlightTextLayerMatches(textLayer, findQuery);
          }
        }
      } catch (err: any) {
        if (err?.name !== "RenderingCancelledException") {
          console.warn(`Render error on page ${pageNumber}:`, err);
        }
      }
    },
    [scaleMultiplier, spreadMode, findQuery, highlightTextLayerMatches]
  );

  useEffect(() => {
    if (loading || !numPages || !pdfDocRef.current) return;
    for (let p = 1; p <= numPages; p++) {
      const canvas = canvasRefs.current[p];
      if (canvas) renderPage(p, canvas);
    }
  }, [loading, numPages, scaleMultiplier, spreadMode, renderPage]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const obs = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!loading && numPages && pdfDocRef.current) {
          for (let p = 1; p <= numPages; p++) {
            const canvas = canvasRefs.current[p];
            if (canvas) renderPage(p, canvas);
          }
        }
      }, 150);
    });
    obs.observe(container);
    return () => {
      obs.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [loading, numPages, renderPage]);

  // Apply SyncTeX forward highlight & scroll into view
  useEffect(() => {
    if (!highlightBox) return;
    setActiveHighlight(highlightBox);
    setPageInput(String(highlightBox.page));
    wrapperRefs.current[highlightBox.page]?.scrollIntoView({ behavior: "smooth", block: "center" });
    const timer = setTimeout(() => setActiveHighlight(null), 4000);
    return () => clearTimeout(timer);
  }, [highlightBox]);

  // Search PDF pages when findQuery changes
  useEffect(() => {
    let active = true;
    const doc = pdfDocRef.current;
    const needle = findQuery.trim().toLowerCase();

    for (let p = 1; p <= numPages; p++) {
      highlightTextLayerMatches(textLayerRefs.current[p], findQuery);
    }

    if (!doc || !needle) {
      setFindHits([]);
      setFindIndex(0);
      return;
    }

    const searchAll = async () => {
      const hits: SearchHit[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        try {
          const page = await doc.getPage(p);
          const tc = await page.getTextContent();
          const fullText = tc.items.map((it: any) => it.str || "").join(" ").toLowerCase();
          if (fullText.includes(needle)) {
            hits.push({ pageNum: p });
          }
        } catch {}
      }
      if (!active) return;
      setFindHits(hits);
      setFindIndex(0);
      if (hits.length > 0) {
        wrapperRefs.current[hits[0].pageNum]?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };
    const timer = setTimeout(searchAll, 160);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [findQuery, numPages, highlightTextLayerMatches]);

  const stepFindHit = (delta: number) => {
    if (!findHits.length) return;
    const nextIdx = (findIndex + delta + findHits.length) % findHits.length;
    setFindIndex(nextIdx);
    const p = findHits[nextIdx].pageNum;
    setPageInput(String(p));
    wrapperRefs.current[p]?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const handlePageMount = useCallback(
    (
      pageNum: number,
      canvas: HTMLCanvasElement | null,
      wrapper: HTMLDivElement | null,
      textLayer: HTMLDivElement | null
    ) => {
      canvasRefs.current[pageNum] = canvas;
      wrapperRefs.current[pageNum] = wrapper;
      textLayerRefs.current[pageNum] = textLayer;
      if (canvas && !loading && pdfDocRef.current) {
        renderPage(pageNum, canvas);
      }
    },
    [loading, renderPage]
  );

  const handleDoubleClickSurface = useCallback(
    (pageNum: number, e: React.MouseEvent<HTMLDivElement>) => {
      if (!onDoubleClickPoint) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const metrics = pageScales[pageNum];
      if (!metrics || !rect.width || !rect.height) return;

      const cssX = e.clientX - rect.left;
      const cssY = e.clientY - rect.top;
      const ptX = Math.round((cssX / rect.width) * metrics.ptWidth);
      const ptY = Math.round((cssY / rect.height) * metrics.ptHeight);
      onDoubleClickPoint(pageNum, ptX, ptY);
    },
    [onDoubleClickPoint, pageScales]
  );

  const jumpToPage = (targetPage: number) => {
    const clamped = Math.max(1, Math.min(numPages || 1, targetPage));
    setPageInput(String(clamped));
    wrapperRefs.current[clamped]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          setFindOpen(true);
          setTimeout(() => findInputRef.current?.focus(), 20);
        }
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        background: "var(--surface-canvas, #0d1117)",
        overflow: "hidden",
        outline: "none",
      }}
    >
      <style>{`
        .oo-pdf-text-layer {
          position: absolute;
          inset: 0;
          overflow: hidden;
          line-height: 1;
          user-select: text;
          -webkit-user-select: text;
          z-index: 2;
        }
        .oo-pdf-text-layer span,
        .oo-pdf-text-layer br {
          color: transparent;
          position: absolute;
          white-space: pre;
          cursor: text;
          transform-origin: 0% 0%;
        }
        .oo-pdf-text-layer ::selection {
          background: rgba(56, 139, 253, 0.35);
          color: transparent;
        }
      `}</style>

      {/* Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "6px 10px",
          background: "var(--surface-panel, #161b22)",
          borderBottom: "1px solid var(--border-subtle, #2d333b)",
          flexShrink: 0,
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input
            type="number"
            min={1}
            max={Math.max(1, numPages)}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const n = parseInt(pageInput, 10);
                if (Number.isFinite(n)) jumpToPage(n);
              }
            }}
            onBlur={() => {
              const n = parseInt(pageInput, 10);
              if (Number.isFinite(n) && n >= 1 && n <= numPages) jumpToPage(n);
            }}
            style={{
              width: 42,
              padding: "2px 4px",
              fontSize: "0.75rem",
              fontFamily: "var(--font-mono, monospace)",
              background: "var(--surface-input, #0d1117)",
              color: "var(--quill, #e6edf3)",
              border: "1px solid var(--border-subtle, #2d333b)",
              borderRadius: 4,
              textAlign: "center",
            }}
            title="Jump to page"
          />
          <span
            style={{
              fontSize: "0.75rem",
              fontFamily: "var(--font-mono, monospace)",
              color: "var(--quill-muted, #8b949e)",
            }}
          >
            / {loading ? "…" : numPages}
          </span>
          <button
            type="button"
            onClick={() => {
              setFindOpen((v) => !v);
              setTimeout(() => findInputRef.current?.focus(), 20);
            }}
            className={`btn-sm ${findOpen ? "btn-primary" : ""}`}
            style={{ fontSize: "0.72rem", padding: "2px 7px" }}
            title="Search text in PDF (Ctrl+F)"
          >
            Find
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            onClick={() => setSpreadMode((m) => (m === "single" ? "double" : "single"))}
            className={`btn-sm ${spreadMode === "double" ? "btn-primary" : ""}`}
            style={{ fontSize: "0.72rem", padding: "2px 7px" }}
            title="Toggle 1-page / 2-page spread layout"
          >
            {spreadMode === "double" ? "2-Up" : "1-Up"}
          </button>
          {onToggleDarkModePdf && (
            <button
              type="button"
              onClick={onToggleDarkModePdf}
              className="btn-sm"
              style={{
                fontSize: "0.72rem",
                padding: "2px 8px",
                background: darkModePdf ? "rgba(200,169,110,0.2)" : undefined,
                borderColor: darkModePdf ? "rgba(200,169,110,0.5)" : undefined,
              }}
              title="Toggle inverted dark-mode colors on PDF pages"
            >
              {darkModePdf ? "☾ Dark" : "☀ Paper"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setScaleMultiplier((s) => Math.max(0.5, +(s - 0.15).toFixed(2)))}
            disabled={scaleMultiplier <= 0.5}
            className="btn-sm"
            style={{ padding: "2px 7px" }}
            title="Zoom out"
          >
            -
          </button>
          <button
            type="button"
            onClick={() => setScaleMultiplier(1.0)}
            className="btn-sm"
            style={{ padding: "2px 6px", minWidth: 44, fontSize: "0.72rem" }}
            title="Reset zoom to fit width"
          >
            {Math.round(scaleMultiplier * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setScaleMultiplier((s) => Math.min(3.0, +(s + 0.15).toFixed(2)))}
            disabled={scaleMultiplier >= 3.0}
            className="btn-sm"
            style={{ padding: "2px 7px" }}
            title="Zoom in"
          >
            +
          </button>
          {headerRightExtra}
        </div>
      </div>

      {/* Find-in-PDF bar */}
      {findOpen && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "5px 10px",
            background: "var(--surface-panel, #161b22)",
            borderBottom: "1px solid var(--border-subtle, #2d333b)",
            fontSize: "0.75rem",
          }}
        >
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") stepFindHit(e.shiftKey ? -1 : 1);
              if (e.key === "Escape") {
                setFindOpen(false);
                setFindQuery("");
              }
            }}
            placeholder="Find text in PDF…"
            style={{
              flex: 1,
              minWidth: 0,
              padding: "3px 8px",
              fontSize: "0.76rem",
              background: "var(--surface-input, #0d1117)",
              color: "var(--quill, #e6edf3)",
              border: "1px solid var(--border-subtle, #2d333b)",
              borderRadius: 4,
            }}
          />
          <span style={{ color: "var(--quill-muted)", fontFamily: "var(--font-mono)", fontSize: "0.72rem" }}>
            {findHits.length > 0 ? `${findIndex + 1}/${findHits.length} pg` : findQuery ? "0 matches" : ""}
          </span>
          <button type="button" className="btn-sm" onClick={() => stepFindHit(-1)} disabled={!findHits.length}>
            ↑
          </button>
          <button type="button" className="btn-sm" onClick={() => stepFindHit(1)} disabled={!findHits.length}>
            ↓
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => {
              setFindOpen(false);
              setFindQuery("");
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Scrollable canvas stack */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          overflowX: "auto",
          WebkitOverflowScrolling: "touch",
          padding: "16px 8px 40px",
          display: spreadMode === "double" && numPages > 1 ? "grid" : "flex",
          gridTemplateColumns: spreadMode === "double" && numPages > 1 ? "repeat(2, minmax(0, 1fr))" : undefined,
          flexDirection: "column",
          alignItems: "center",
          justifyItems: "center",
          gap: 16,
        }}
      >
        {loading && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
              padding: "40px 16px",
              color: "var(--quill-muted, #8b949e)",
              fontSize: "0.8125rem",
            }}
          >
            <div
              style={{
                width: 24,
                height: 24,
                border: "2px solid rgba(200,169,110,0.2)",
                borderTopColor: "var(--lamp, #c8a96e)",
                borderRadius: "50%",
                animation: "spin 0.8s linear infinite",
              }}
            />
            <span>Rendering PDF…</span>
          </div>
        )}

        {error && (
          <div
            style={{
              padding: 16,
              background: "rgba(235, 87, 87, 0.08)",
              border: "1px solid rgba(235, 87, 87, 0.25)",
              borderRadius: 6,
              color: "#eb5757",
              fontSize: "0.8125rem",
              textAlign: "center",
              maxWidth: 320,
              margin: "24px auto",
            }}
          >
            <p style={{ fontWeight: 600, marginBottom: 6 }}>Could not render preview</p>
            <p style={{ fontSize: "0.75rem", opacity: 0.85, marginBottom: 12 }}>{error}</p>
            <a
              href={pdfUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-block",
                padding: "6px 12px",
                background: "rgba(235, 87, 87, 0.15)",
                color: "#eb5757",
                borderRadius: 4,
                fontSize: "0.75rem",
                textDecoration: "none",
                fontWeight: 600,
              }}
            >
              Open PDF directly ↗
            </a>
          </div>
        )}

        {!loading &&
          !error &&
          numPages > 0 &&
          Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => {
            let hlStyle: React.CSSProperties | null = null;
            const metrics = pageScales[pageNum];
            if (activeHighlight && activeHighlight.page === pageNum && metrics) {
              const s = metrics.scale;
              hlStyle = {
                left: `${Math.max(0, activeHighlight.x * s - 4)}px`,
                top: `${Math.max(0, (activeHighlight.y - activeHighlight.h) * s - 2)}px`,
                width: `${Math.max(28, activeHighlight.w * s + 8)}px`,
                height: `${Math.max(16, activeHighlight.h * s + 4)}px`,
              };
            }
            return (
              <PageCanvas
                key={pageNum}
                pageNum={pageNum}
                numPages={numPages}
                onMount={handlePageMount}
                highlightStyle={hlStyle}
                darkModePdf={darkModePdf}
                onDoubleClick={onDoubleClickPoint ? handleDoubleClickSurface : undefined}
              />
            );
          })}
      </div>
    </div>
  );
}
