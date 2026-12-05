"use client";

import React, { useCallback, useEffect, useState } from "react";

interface CheckpointItem {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  message: string;
  isCheckpoint: boolean;
  tags: string[];
}

interface ProjectHistoryModalProps {
  project: string;
  activeFile: string | null;
  mainFile: string;
  onClose: () => void;
  onRestored: () => void;
}

/**
 * Project-wide version history modal with checkpoint tagging, project rollback,
 * and `latexdiff` redline PDF comparison preview.
 */
export default function ProjectHistoryModal({
  project,
  activeFile,
  mainFile,
  onClose,
  onRestored,
}: ProjectHistoryModalProps) {
  const [checkpoints, setCheckpoints] = useState<CheckpointItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const [newDesc, setNewDesc] = useState("");
  const [newTag, setNewTag] = useState("");
  const [creating, setCreating] = useState(false);

  const [diffFile, setDiffFile] = useState<string>(
    activeFile && activeFile.endsWith(".tex") ? activeFile : mainFile || "main.tex"
  );
  const [diffOldSha, setDiffOldSha] = useState<string>("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffPdfUrl, setDiffPdfUrl] = useState<string | null>(null);

  const loadCheckpoints = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/checkpoints?limit=35`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load checkpoints");
      const list: CheckpointItem[] = data.checkpoints || [];
      setCheckpoints(list);
      if (list.length > 0 && !diffOldSha) {
        setDiffOldSha(list[Math.min(1, list.length - 1)].sha);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [project, diffOldSha]);

  useEffect(() => {
    loadCheckpoints();
  }, [loadCheckpoints]);

  const handleCreateCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDesc.trim()) return;
    setCreating(true);
    setStatus(null);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/checkpoints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          description: newDesc.trim(),
          tag: newTag.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to create checkpoint");
      setStatus(`Created checkpoint tag "${data.tag}" at ${data.commitSha?.slice(0, 7)}`);
      setNewDesc("");
      setNewTag("");
      await loadCheckpoints();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const handleRollback = async (sha: string, label: string) => {
    if (!window.confirm(`Roll back entire project "${project}" to ${label}? This overwrites working files and creates a rollback commit.`)) {
      return;
    }
    setError(null);
    setStatus("Rolling back project…");
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/checkpoints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rollback", checkpointId: sha }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Rollback failed");
      setStatus(`Restored ${project} to ${label}`);
      onRestored();
      await loadCheckpoints();
    } catch (err: any) {
      setError(err.message);
      setStatus(null);
    }
  };

  const handleGenerateDiffPdf = async (shaToCompare?: string) => {
    const oldSha = shaToCompare || diffOldSha;
    if (!oldSha) return;
    setDiffOldSha(oldSha);
    setDiffLoading(true);
    setError(null);
    setStatus(`Compiling latexdiff redline PDF against ${oldSha.slice(0, 7)}…`);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/diff-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          oldSha,
          newSha: "WORKING",
          filePath: diffFile,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "latexdiff PDF compilation failed");
      }
      setDiffPdfUrl(data.pdfUrl);
      setStatus(`Generated redline diff PDF (${diffFile} vs ${oldSha.slice(0, 7)})`);
    } catch (err: any) {
      setError(err.message);
      setStatus(null);
    } finally {
      setDiffLoading(false);
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 80,
        background: "rgba(0,0,0,0.65)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(1080px, 96vw)",
          height: "min(84vh, 760px)",
          background: "var(--surface-panel, #161b22)",
          border: "1px solid var(--border-subtle, #30363d)",
          borderRadius: 10,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 20px 50px rgba(0,0,0,0.5)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle, #30363d)",
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: "1rem", color: "var(--quill)" }}>
              Project Checkpoints &amp; Redline Diff — {project}
            </h3>
            <span style={{ fontSize: "0.75rem", color: "var(--quill-muted)" }}>
              Tag milestones, roll back project history, or compile a redline diff PDF against working files.
            </span>
          </div>
          <button type="button" className="btn-sm" onClick={onClose}>
            ✕ Close
          </button>
        </div>

        {(error || status) && (
          <div
            style={{
              padding: "7px 16px",
              fontSize: "0.78rem",
              background: error ? "rgba(235,87,87,0.12)" : "rgba(56,139,253,0.12)",
              color: error ? "#f87171" : "#79c0ff",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            {error || status}
          </div>
        )}

        <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: diffPdfUrl ? "1fr 1.15fr" : "1fr" }}>
          <div style={{ display: "flex", flexDirection: "column", minHeight: 0, borderRight: diffPdfUrl ? "1px solid var(--border-subtle)" : "none" }}>
            <form
              onSubmit={handleCreateCheckpoint}
              style={{
                padding: 12,
                borderBottom: "1px solid var(--border-subtle)",
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Checkpoint description (e.g. Before Camera-Ready Edits)"
                style={{
                  flex: 2,
                  minWidth: 200,
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--surface-input, #0d1117)",
                  color: "var(--quill)",
                  fontSize: "0.82rem",
                }}
              />
              <input
                type="text"
                value={newTag}
                onChange={(e) => setNewTag(e.target.value)}
                placeholder="Optional tag (v1.0)"
                style={{
                  flex: 1,
                  minWidth: 120,
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--surface-input, #0d1117)",
                  color: "var(--quill)",
                  fontSize: "0.82rem",
                }}
              />
              <button type="submit" className="btn-sm btn-primary" disabled={creating || !newDesc.trim()}>
                {creating ? "Tagging…" : "+ Save Checkpoint"}
              </button>
            </form>

            <div
              style={{
                padding: "8px 12px",
                borderBottom: "1px solid var(--border-subtle)",
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: "0.78rem",
                background: "rgba(255,255,255,0.02)",
              }}
            >
              <span style={{ color: "var(--quill-muted)", whiteSpace: "nowrap" }}>Diff file:</span>
              <input
                type="text"
                value={diffFile}
                onChange={(e) => setDiffFile(e.target.value)}
                title={diffFile}
                style={{
                  flex: 1,
                  minWidth: 200,
                  padding: "4px 8px",
                  borderRadius: 4,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--surface-input, #0d1117)",
                  color: "var(--quill)",
                  fontFamily: "var(--font-mono)",
                  fontSize: "0.76rem",
                }}
              />
              <button
                type="button"
                className="btn-sm"
                disabled={diffLoading || !diffOldSha}
                onClick={() => handleGenerateDiffPdf()}
              >
                {diffLoading ? "Generating…" : "Compile Diff PDF"}
              </button>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: 10 }}>
              {loading ? (
                <div style={{ padding: 16, color: "var(--quill-muted)", fontSize: "0.82rem" }}>
                  Loading project history…
                </div>
              ) : checkpoints.length === 0 ? (
                <div style={{ padding: 16, color: "var(--quill-muted)", fontSize: "0.82rem" }}>
                  No commits found for this project yet.
                </div>
              ) : (
                checkpoints.map((c) => (
                  <div
                    key={c.sha}
                    style={{
                      padding: "8px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--border-subtle)",
                      background: c.sha === diffOldSha ? "rgba(56,139,253,0.08)" : "transparent",
                      marginBottom: 8,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <code style={{ fontSize: "0.74rem", color: "#58a6ff" }}>{c.shortSha}</code>
                        {c.tags.map((t) => (
                          <span
                            key={t}
                            style={{
                              fontSize: "0.68rem",
                              padding: "1px 6px",
                              borderRadius: 99,
                              background: "rgba(200,169,110,0.16)",
                              color: "#e5c07b",
                              border: "1px solid rgba(200,169,110,0.35)",
                            }}
                          >
                            {t}
                          </span>
                        ))}
                        <span style={{ fontSize: "0.82rem", color: "var(--quill)", fontWeight: 500 }}>
                          {c.message}
                        </span>
                      </div>
                      <div style={{ fontSize: "0.72rem", color: "var(--quill-muted)", marginTop: 2 }}>
                        {c.author} · {new Date(c.date).toLocaleString()}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn-sm"
                        style={{ fontSize: "0.72rem" }}
                        disabled={diffLoading}
                        onClick={() => handleGenerateDiffPdf(c.sha)}
                        title={`Compare ${diffFile} against ${c.shortSha} with latexdiff`}
                      >
                        Redline Diff
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        style={{ fontSize: "0.72rem" }}
                        onClick={() => handleRollback(c.tags[0] || c.sha, c.tags[0] || c.shortSha)}
                      >
                        Restore
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {diffPdfUrl && (
            <div style={{ display: "flex", flexDirection: "column", minHeight: 0, background: "#20242b" }}>
              <div
                style={{
                  padding: "6px 12px",
                  background: "#161b22",
                  borderBottom: "1px solid var(--border-subtle)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: "0.76rem",
                }}
              >
                <span style={{ color: "var(--quill)" }}>Redline Diff PDF Preview</span>
                <a href={diffPdfUrl} target="_blank" rel="noreferrer" style={{ color: "#58a6ff", textDecoration: "none" }}>
                  Open in tab ↗
                </a>
              </div>
              <iframe src={diffPdfUrl} title="latexdiff Redline PDF" style={{ flex: 1, border: "none", width: "100%" }} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
