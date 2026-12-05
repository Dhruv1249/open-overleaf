"use client";

import { useEffect, useState, use } from "react";

interface SharedFileEntry {
  name: string;
  path: string;
  type: "file" | "dir";
  size: number;
}

interface ShareProjectPayload {
  ok: boolean;
  project: string;
  mainFile: string;
  description?: string;
  expiresAt?: number;
  files: SharedFileEntry[];
}

export default function ShareViewerPage({
  params,
}: {
  params: Promise<{ ticket: string }>;
}) {
  const { ticket } = use(params);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<ShareProjectPayload | null>(null);
  const [isPdfOnly, setIsPdfOnly] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string>("");
  const [fileContent, setFileContent] = useState<string>("");
  const [fileIsBinary, setFileIsBinary] = useState(false);
  const [activeView, setActiveView] = useState<"split" | "pdf" | "code">("split");

  useEffect(() => {
    let active = true;
    const loadShare = async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/transfer/${encodeURIComponent(ticket)}`);
        const ct = res.headers.get("content-type") || "";
        if (ct.includes("application/pdf")) {
          if (active) {
            setIsPdfOnly(true);
            setActiveView("pdf");
            setLoading(false);
          }
          return;
        }

        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || "Invalid or expired share link");
        }
        if (!active) return;
        setMeta(data);
        const firstTex = data.files?.find((f: SharedFileEntry) => f.type === "file" && f.path === data.mainFile)
          || data.files?.find((f: SharedFileEntry) => f.type === "file" && f.name.endsWith(".tex"))
          || data.files?.find((f: SharedFileEntry) => f.type === "file");
        if (firstTex) {
          setSelectedFile(firstTex.path);
        }
      } catch (err: any) {
        if (active) setError(err.message || "Unable to open shared link");
      } finally {
        if (active) setLoading(false);
      }
    };
    loadShare();
    return () => { active = false; };
  }, [ticket]);

  useEffect(() => {
    if (!selectedFile || isPdfOnly) return;
    let active = true;
    const loadFile = async () => {
      try {
        const res = await fetch(
          `/api/transfer/${encodeURIComponent(ticket)}?file=${encodeURIComponent(selectedFile)}`
        );
        const data = await res.json();
        if (!active || !data.ok) return;
        setFileIsBinary(Boolean(data.isBinary));
        setFileContent(data.content ?? "");
      } catch {}
    };
    loadFile();
    return () => { active = false; };
  }, [ticket, selectedFile, isPdfOnly]);

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#0e1116", color: "#e6edf3" }}>
        <div style={{ fontSize: "0.95rem", color: "#9da7b3" }}>Loading shared document…</div>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#0e1116", color: "#e6edf3", padding: 24 }}>
        <div style={{ maxWidth: 440, textAlign: "center", background: "#161b22", border: "1px solid #30363d", borderRadius: 10, padding: 28 }}>
          <h2 style={{ margin: "0 0 8px", fontSize: "1.15rem" }}>Share Link Unavailable</h2>
          <p style={{ margin: 0, color: "#9da7b3", fontSize: "0.9rem" }}>{error}</p>
        </div>
      </div>
    );
  }

  const pdfSrc = isPdfOnly
    ? `/api/transfer/${encodeURIComponent(ticket)}`
    : `/api/transfer/${encodeURIComponent(ticket)}?pdf=1`;

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "#0e1116", color: "#e6edf3" }}>
      <header style={{
        height: 48,
        padding: "0 16px",
        borderBottom: "1px solid #30363d",
        background: "#161b22",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <span style={{ fontWeight: 600, fontSize: "0.95rem", color: "#58a6ff" }}>Open-Overleaf</span>
          <span style={{ color: "#6e7681" }}>/</span>
          <span style={{ fontWeight: 600, fontSize: "0.92rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {meta ? meta.project : "Shared PDF"}
          </span>
          <span style={{
            fontSize: "0.72rem",
            padding: "2px 8px",
            borderRadius: 99,
            background: "rgba(56, 139, 253, 0.14)",
            color: "#79c0ff",
            border: "1px solid rgba(56, 139, 253, 0.3)",
          }}>
            Read-Only Share
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {!isPdfOnly && (
            <div style={{ display: "flex", border: "1px solid #30363d", borderRadius: 6, overflow: "hidden" }}>
              {(["split", "code", "pdf"] as const).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setActiveView(mode)}
                  style={{
                    padding: "4px 10px",
                    fontSize: "0.78rem",
                    background: activeView === mode ? "#21262d" : "transparent",
                    color: activeView === mode ? "#f0f6fc" : "#8b949e",
                    border: "none",
                    cursor: "pointer",
                    textTransform: "capitalize",
                  }}
                >
                  {mode}
                </button>
              ))}
            </div>
          )}
          <a
            href={pdfSrc}
            download
            style={{
              padding: "5px 12px",
              fontSize: "0.8rem",
              borderRadius: 6,
              background: "#238636",
              color: "#ffffff",
              textDecoration: "none",
              fontWeight: 500,
            }}
          >
            Download PDF
          </a>
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {!isPdfOnly && activeView !== "pdf" && meta && (
          <>
            <aside style={{ width: 220, borderRight: "1px solid #30363d", background: "#0d1117", overflowY: "auto", padding: 10 }}>
              <div style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.06em", color: "#8b949e", marginBottom: 8 }}>
                Project Files
              </div>
              {meta.files.filter((f) => f.type === "file").map((f) => (
                <button
                  key={f.path}
                  onClick={() => setSelectedFile(f.path)}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "5px 8px",
                    borderRadius: 5,
                    border: "none",
                    background: selectedFile === f.path ? "#1f2937" : "transparent",
                    color: selectedFile === f.path ? "#f0f6fc" : "#9da7b3",
                    fontSize: "0.8rem",
                    fontFamily: "monospace",
                    cursor: "pointer",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={f.path}
                >
                  {f.path}
                </button>
              ))}
            </aside>

            <section style={{ flex: 1, minWidth: 0, overflow: "auto", background: "#0e1116", padding: 16 }}>
              <div style={{ fontSize: "0.78rem", fontFamily: "monospace", color: "#8b949e", marginBottom: 10 }}>
                {selectedFile}
              </div>
              {fileIsBinary ? (
                <div style={{ color: "#9da7b3", fontSize: "0.85rem" }}>
                  Binary asset ({selectedFile}). Use Download PDF or open raw image below:
                  <div style={{ marginTop: 12 }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/transfer/${encodeURIComponent(ticket)}?file=${encodeURIComponent(selectedFile)}&raw=1`}
                      alt={selectedFile}
                      style={{ maxWidth: "100%", borderRadius: 6, border: "1px solid #30363d" }}
                    />
                  </div>
                </div>
              ) : (
                <pre style={{
                  margin: 0,
                  padding: 14,
                  borderRadius: 8,
                  background: "#161b22",
                  border: "1px solid #30363d",
                  fontSize: "0.82rem",
                  lineHeight: 1.55,
                  overflowX: "auto",
                  color: "#e6edf3",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}>
                  {fileContent}
                </pre>
              )}
            </section>
          </>
        )}

        {(isPdfOnly || activeView !== "code") && (
          <section style={{
            flex: 1,
            minWidth: 0,
            borderLeft: !isPdfOnly && activeView === "split" ? "1px solid #30363d" : "none",
            background: "#20242b",
          }}>
            <iframe
              src={pdfSrc}
              title="Shared PDF Preview"
              style={{ width: "100%", height: "100%", border: "none" }}
            />
          </section>
        )}
      </div>
    </div>
  );
}
