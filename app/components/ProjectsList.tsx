"use client";

import { useEffect, useState, useCallback, useRef } from "react";

type Project = { name: string; manifest?: any };
type Session = { login: string; avatar_url?: string } | null;

function GitHubIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
    </svg>
  );
}
function FolderSvg({ active }: { active: boolean }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      style={{ color: active ? "var(--lamp)" : "var(--quill-muted)", flexShrink: 0, transition: "color 100ms" }}>
      <path d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L10.707 6.7A1 1 0 0011.414 7H19a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
    </svg>
  );
}
function PlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <line x1="7" y1="2" x2="7" y2="12" />
      <line x1="2" y1="7" x2="12" y2="7" />
    </svg>
  );
}
function UploadZipIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 10.5v2.5h11v-2.5" />
      <path d="M8 9.5V3" />
      <path d="M5 5.5L8 3L11 5.5" />
    </svg>
  );
}
function DownloadZipIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 10.5v2.5h11v-2.5" />
      <path d="M8 2.5V9.5" />
      <path d="M5 6.5L8 9.5L11 6.5" />
    </svg>
  );
}
function SyncIcon({ spinning }: { spinning?: boolean }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"
      style={spinning ? { animation: "spin 0.8s linear infinite" } : undefined}>
      <path d="M2.5 8A5.5 5.5 0 1 1 8 13.5" />
      <polyline points="2.5,4.5 2.5,8 6,8" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <polyline points="3,5 13,5" />
      <path d="M6 5V3h4v2" />
      <path d="M4 5l1 9h6l1-9" />
    </svg>
  );
}
function CloneIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="5" width="8.5" height="8.5" rx="1.2" />
      <path d="M11 5V3.2A1.2 1.2 0 009.8 2H3.2A1.2 1.2 0 002 3.2v6.6A1.2 1.2 0 003.2 11H5" />
    </svg>
  );
}

const STARTER_TEMPLATE_OPTIONS = [
  { id: "blank",   label: "Blank Document",          desc: "Minimal single main.tex" },
  { id: "article", label: "Academic Article + Bib",  desc: "Modular sections/ + references.bib" },
  { id: "ieee",    label: "IEEE Conference",         desc: "Two-column IEEEtran template" },
  { id: "llncs",   label: "Springer LNCS",           desc: "LNCS conference paper layout" },
  { id: "beamer",  label: "Beamer Slides",           desc: "16:9 presentation slides" },
  { id: "resume",  label: "Academic CV / Resume",    desc: "Clean TeX CV layout (XeLaTeX)" },
];

function Modal({
  title, onClose, children,
}: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);
  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 900,
      display: "flex", alignItems: "center", justifyContent: "center",
      background: "rgba(0,0,0,0.55)", backdropFilter: "blur(3px)",
      padding: 16,
    }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{
        background: "var(--ink-float)", border: "1px solid var(--rule-emphasis)",
        borderRadius: "var(--r-md)", padding: 24, width: "100%", maxWidth: 420,
        boxSizing: "border-box",
        boxShadow: "0 24px 60px rgba(0,0,0,0.6)",
        overflow: "hidden",
      }}>
        <div style={{ fontSize: "0.875rem", fontWeight: 700, color: "var(--quill-primary)", marginBottom: 16, wordBreak: "break-word" }}>{title}</div>
        {children}
      </div>
    </div>
  );
}

export default function ProjectsList({ onSelect }: { onSelect: (name: string) => void }) {
  const [projects,       setProjects]       = useState<Project[] | null>(null);
  const [session,        setSession]        = useState<Session>(null);
  const [loading,        setLoading]        = useState(true);
  const [activeProject,  setActiveProject]  = useState<string | null>(null);
  const [hoveredProject, setHoveredProject] = useState<string | null>(null);

  const [showCreate,     setShowCreate]     = useState(false);
  const [createName,     setCreateName]     = useState("");
  const [createDesc,     setCreateDesc]     = useState("");
  const [createTemplate, setCreateTemplate] = useState("blank");
  const [creating,       setCreating]       = useState(false);
  const [createError,    setCreateError]    = useState<string | null>(null);

  const [cloneSource, setCloneSource] = useState<string | null>(null);
  const [cloneName,   setCloneName]   = useState("");
  const [cloning,     setCloning]     = useState(false);
  const [cloneError,  setCloneError]  = useState<string | null>(null);

  const [showImportZip, setShowImportZip] = useState(false);
  const [zipFile,       setZipFile]       = useState<File | null>(null);
  const [zipName,       setZipName]       = useState("");
  const [zipDesc,       setZipDesc]       = useState("");
  const [importingZip,  setImportingZip]  = useState(false);
  const [importError,   setImportError]   = useState<string | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const [syncingGit,   setSyncingGit]   = useState(false);
  const [syncNotice,   setSyncNotice]   = useState<string | null>(null);

  const [deleteTarget,  setDeleteTarget]  = useState<string | null>(null);
  const [deleting,      setDeleting]      = useState(false);
  const [deleteError,   setDeleteError]   = useState<string | null>(null);

  const loadData = useCallback(() => {
    setLoading(true);
    Promise.all([
      fetch("/api/projects").then((r) => r.json()),
      fetch("/api/auth/session").then((r) => r.json()),
    ])
      .then(([pRes, sRes]) => {
        setProjects(pRes.projects || []);
        setSession(sRes.user || null);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const handleConnect = () => { window.location.href = "/api/auth/github/login"; };

  const handleSyncGit = useCallback(async () => {
    if (syncingGit) return;
    setSyncingGit(true);
    setSyncNotice(null);
    try {
      const res = await fetch("/api/projects/sync", { method: "POST" });
      const data = await res.json();
      setSyncNotice(data.message || (data.ok ? "Synced" : "Sync failed"));
      if (data.changed) loadData();
      setTimeout(() => setSyncNotice(null), 3500);
    } catch (e: any) {
      setSyncNotice(e.message);
      setTimeout(() => setSyncNotice(null), 3500);
    } finally {
      setSyncingGit(false);
    }
  }, [syncingGit, loadData]);

  const openCreate = () => {
    setCreateName(""); setCreateDesc(""); setCreateTemplate("blank"); setCreateError(null); setShowCreate(true);
  };
  const submitCreate = useCallback(async () => {
    if (!createName.trim()) return;
    setCreating(true); setCreateError(null);
    try {
      const res  = await fetch("/api/projects/clone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName.trim(),
          template: createTemplate,
          description: createDesc.trim(),
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to create project");
      setShowCreate(false);
      loadData();
      if (data.name) {
        setActiveProject(data.name);
        onSelect(data.name);
      }
    } catch (e: any) { setCreateError(e.message); }
    finally { setCreating(false); }
  }, [createName, createDesc, createTemplate, loadData, onSelect]);

  const submitClone = useCallback(async () => {
    if (!cloneSource || !cloneName.trim()) return;
    setCloning(true); setCloneError(null);
    try {
      const res = await fetch("/api/projects/clone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceProject: cloneSource, name: cloneName.trim() }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to clone project");
      setCloneSource(null);
      loadData();
      if (data.name) {
        setActiveProject(data.name);
        onSelect(data.name);
      }
    } catch (e: any) { setCloneError(e.message); }
    finally { setCloning(false); }
  }, [cloneSource, cloneName, loadData, onSelect]);

  const openImportZip = () => {
    setZipFile(null); setZipName(""); setZipDesc(""); setImportError(null); setShowImportZip(true);
  };
  const submitImportZip = useCallback(async () => {
    if (!zipFile) return;
    setImportingZip(true); setImportError(null);
    try {
      const form = new FormData();
      form.append("file", zipFile);
      form.append("name", zipName.trim() || zipFile.name.replace(/\.zip$/i, ""));
      form.append("description", zipDesc.trim());
      const res = await fetch("/api/projects/import-zip", { method: "POST", body: form });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to import ZIP");
      setShowImportZip(false);
      loadData();
      if (data.name) {
        setActiveProject(data.name);
        onSelect(data.name);
      }
    } catch (e: any) { setImportError(e.message); }
    finally { setImportingZip(false); }
  }, [zipFile, zipName, zipDesc, loadData, onSelect]);

  const submitDelete = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true); setDeleteError(null);
    try {
      const res  = await fetch(`/api/projects?name=${encodeURIComponent(deleteTarget)}`, { method: "DELETE" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to delete project");
      setDeleteTarget(null);
      if (activeProject === deleteTarget) setActiveProject(null);
      loadData();
    } catch (e: any) { setDeleteError(e.message); }
    finally { setDeleting(false); }
  }, [deleteTarget, activeProject, loadData]);

  if (loading) {
    return (
      <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <div className="panel-header">
          <div className="skeleton" style={{ width: 60, height: 10 }} />
        </div>
        {[...Array(4)].map((_, i) => (
          <div key={i} style={{ padding: "10px 16px", borderBottom: "1px solid var(--rule-faint)" }}>
            <div className="skeleton" style={{ width: `${50 + i * 10}%`, height: 10, marginBottom: 6 }} />
            <div className="skeleton" style={{ width: "70%", height: 8 }} />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div className="panel-header">
        <span className="panel-header-label">Projects</span>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {session && (
            <>
              <button
                className="icon-btn"
                title="Sync with GitHub remote"
                onClick={handleSyncGit}
                disabled={syncingGit}
              >
                <SyncIcon spinning={syncingGit} />
              </button>
              <button
                className="icon-btn"
                title="Import Project (.zip)"
                onClick={openImportZip}
                style={{ color: "var(--lamp)" }}
              >
                <UploadZipIcon />
              </button>
              <button
                className="icon-btn"
                title="New Project"
                onClick={openCreate}
                style={{ color: "var(--lamp)" }}
              >
                <PlusIcon />
              </button>
            </>
          )}
          {!session && (
            <button className="btn-sm btn-primary" onClick={handleConnect} style={{ fontSize: "0.75rem" }}>
              <GitHubIcon />
              Connect
            </button>
          )}
        </div>
      </div>

      {syncNotice && (
        <div style={{
          padding: "5px 12px",
          fontSize: "0.7rem",
          fontFamily: "var(--font-mono)",
          color: "var(--lamp)",
          background: "rgba(200,169,110,0.08)",
          borderBottom: "1px solid var(--rule-faint)",
        }}>
          {syncNotice}
        </div>
      )}

      {!session && (
        <div className="auth-notice">
          <div className="auth-notice-title">GitHub not connected</div>
          <div className="auth-notice-body" style={{ marginBottom: 10 }}>
            Connect to load projects from your GitHub repository.
          </div>
          <button className="btn-sm btn-primary" onClick={handleConnect}>
            <GitHubIcon />
            Connect GitHub
          </button>
        </div>
      )}

      <div className="panel-scroll" style={{ flex: 1 }}>
        {projects && projects.length > 0 ? (
          projects.map((p) => (
            <div
              key={p.name}
              className={`project-card ${activeProject === p.name ? "active" : ""}`}
              style={{ position: "relative" }}
              onMouseEnter={() => setHoveredProject(p.name)}
              onMouseLeave={() => setHoveredProject(null)}
              onClick={() => {
                setActiveProject(p.name);
                onSelect(p.name);
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                <FolderSvg active={activeProject === p.name} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="project-name" title={p.name}>{p.name}</div>
                  {p.manifest?.description && (
                    <div className="project-desc">{p.manifest.description}</div>
                  )}
                  <div className="project-meta" style={{ marginTop: 4, gap: 6 }}>
                    <span className="chip chip-neutral" style={{ fontSize: "0.6875rem", padding: "1px 5px" }}>
                      {p.manifest?.engine || p.manifest?.compiler || "auto"}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.75rem", color: "var(--quill-muted)" }}>
                      {p.manifest?.branch || "main"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Hover actions: Duplicate + Download ZIP + Delete */}
              <div
                style={{
                  position: "absolute", top: 10, right: 10,
                  display: "flex", gap: 4,
                  opacity: hoveredProject === p.name ? 1 : 0,
                  pointerEvents: hoveredProject === p.name ? "auto" : "none",
                  transition: "opacity 0.15s ease",
                }}
              >
                <button
                  title={`Duplicate project "${p.name}"`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCloneError(null);
                    setCloneSource(p.name);
                    setCloneName(`${p.name}-copy`);
                  }}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 26, height: 26,
                    background: "rgba(56,139,253,0.12)",
                    border: "1px solid rgba(56,139,253,0.3)",
                    borderRadius: "var(--r-sm)",
                    color: "#79c0ff",
                    cursor: "pointer",
                  }}
                >
                  <CloneIcon />
                </button>
                <a
                  href={`/api/projects/${encodeURIComponent(p.name)}/export-zip?includePdf=1`}
                  download={`${p.name}.zip`}
                  title={`Download "${p.name}" as .zip`}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 26, height: 26,
                    background: "rgba(200,169,110,0.12)",
                    border: "1px solid rgba(200,169,110,0.3)",
                    borderRadius: "var(--r-sm)",
                    color: "var(--lamp)",
                    textDecoration: "none",
                  }}
                >
                  <DownloadZipIcon />
                </a>
                <button
                  title={`Delete project "${p.name}"`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDeleteError(null);
                    setDeleteTarget(p.name);
                  }}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 26, height: 26,
                    background: "var(--ink-danger-dim)",
                    border: "1px solid rgba(176,82,82,0.25)",
                    borderRadius: "var(--r-sm)",
                    color: "var(--ink-danger)",
                    cursor: "pointer",
                  }}
                >
                  <TrashIcon />
                </button>
              </div>
            </div>
          ))
        ) : (
          <div style={{ padding: "20px 16px" }}>
            <p style={{ fontSize: "0.8125rem", color: "var(--quill-muted)", lineHeight: 1.6 }}>
              {session
                ? "No projects found. Click + to create or upload a .zip project."
                : "Sign in to load your projects."}
            </p>
            {session && (
              <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                <button className="btn-sm btn-primary" onClick={openCreate} style={{ gap: 6 }}>
                  <PlusIcon />
                  New Project
                </button>
                <button className="btn-sm btn-ghost" onClick={openImportZip} style={{ gap: 6 }}>
                  <UploadZipIcon />
                  Upload .zip
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {showCreate && (
        <Modal title="New Project" onClose={() => setShowCreate(false)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", color: "var(--quill-tertiary)", marginBottom: 4 }}>
                Project name *
              </label>
              <input
                type="text"
                autoFocus
                placeholder="my-thesis"
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") submitCreate(); }}
                style={{
                  width: "100%", padding: "7px 10px",
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-primary)",
                  fontSize: "0.875rem", fontFamily: "var(--font-mono)", outline: "none",
                  boxSizing: "border-box",
                }}
                onFocus={(e) => (e.target.style.borderColor = "var(--rule-focus)")}
                onBlur={(e) => (e.target.style.borderColor = "var(--ctrl-border)")}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", color: "var(--quill-tertiary)", marginBottom: 4 }}>
                Starter Template
              </label>
              <select
                value={createTemplate}
                onChange={(e) => setCreateTemplate(e.target.value)}
                style={{
                  width: "100%", padding: "7px 10px",
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-primary)",
                  fontSize: "0.85rem", fontFamily: "var(--font-ui)", outline: "none",
                  boxSizing: "border-box",
                }}
              >
                {STARTER_TEMPLATE_OPTIONS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} — {t.desc}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", color: "var(--quill-tertiary)", marginBottom: 4 }}>
                Description (optional)
              </label>
              <input
                type="text"
                placeholder="Short description…"
                value={createDesc}
                onChange={(e) => setCreateDesc(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") submitCreate(); }}
                style={{
                  width: "100%", padding: "7px 10px",
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-primary)",
                  fontSize: "0.875rem", fontFamily: "var(--font-ui)", outline: "none",
                  boxSizing: "border-box",
                }}
                onFocus={(e) => (e.target.style.borderColor = "var(--rule-focus)")}
                onBlur={(e) => (e.target.style.borderColor = "var(--ctrl-border)")}
              />
            </div>
            <div style={{ fontSize: "0.75rem", color: "var(--quill-muted)" }}>
              Creates a new project with <code>.overleaf.json</code> committed to GitHub.
            </div>
            {createError && (
              <div style={{ fontSize: "0.8125rem", color: "var(--ink-danger)", padding: "6px 8px", background: "var(--ink-danger-dim)", borderRadius: "var(--r-sm)" }}>
                {createError}
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: 16, justifyContent: "flex-end" }}>
            <button className="btn-sm btn-ghost" onClick={() => setShowCreate(false)}>Cancel</button>
            <button
              className="btn-sm"
              onClick={submitCreate}
              disabled={creating || !createName.trim()}
              style={{ background: "var(--lamp-dim)", borderColor: "rgba(200,169,110,0.3)", color: "var(--lamp)" }}
            >
              {creating ? "Creating…" : "Create Project"}
            </button>
          </div>
        </Modal>
      )}

      {cloneSource && (
        <Modal title={`Duplicate "${cloneSource}"`} onClose={() => setCloneSource(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", color: "var(--quill-tertiary)", marginBottom: 4 }}>
                New project name *
              </label>
              <input
                type="text"
                autoFocus
                value={cloneName}
                onChange={(e) => setCloneName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") submitClone(); }}
                style={{
                  width: "100%", padding: "7px 10px",
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-primary)",
                  fontSize: "0.875rem", fontFamily: "var(--font-mono)", outline: "none",
                  boxSizing: "border-box",
                }}
              />
            </div>
            {cloneError && (
              <div style={{ fontSize: "0.8125rem", color: "var(--ink-danger)", padding: "6px 8px", background: "var(--ink-danger-dim)", borderRadius: "var(--r-sm)" }}>
                {cloneError}
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: 16, justifyContent: "flex-end" }}>
            <button className="btn-sm btn-ghost" onClick={() => setCloneSource(null)}>Cancel</button>
            <button
              className="btn-sm btn-primary"
              onClick={submitClone}
              disabled={cloning || !cloneName.trim()}
            >
              {cloning ? "Duplicating…" : "Duplicate Project"}
            </button>
          </div>
        </Modal>
      )}

      {showImportZip && (
        <Modal title="Upload Project (.zip)" onClose={() => setShowImportZip(false)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                setZipFile(f);
                if (f && !zipName) {
                  setZipName(f.name.replace(/\.zip$/i, ""));
                }
              }}
            />
            <button
              type="button"
              onClick={() => zipInputRef.current?.click()}
              style={{
                padding: "14px 12px",
                background: "var(--ctrl-bg)",
                border: "1px dashed var(--rule-emphasis)",
                borderRadius: "var(--r-sm)",
                color: zipFile ? "var(--lamp)" : "var(--quill-secondary)",
                fontFamily: "var(--font-mono)",
                fontSize: "0.8125rem",
                cursor: "pointer",
                textAlign: "center",
              }}
            >
              {zipFile ? `📦 ${zipFile.name} (${Math.round(zipFile.size / 1024)} KB)` : "Click to select a .zip archive…"}
            </button>
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", color: "var(--quill-tertiary)", marginBottom: 4 }}>
                Project name *
              </label>
              <input
                type="text"
                placeholder="imported-paper"
                value={zipName}
                onChange={(e) => setZipName(e.target.value)}
                style={{
                  width: "100%", padding: "7px 10px",
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-primary)",
                  fontSize: "0.875rem", fontFamily: "var(--font-mono)", outline: "none",
                  boxSizing: "border-box",
                }}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", color: "var(--quill-tertiary)", marginBottom: 4 }}>
                Starter Template
              </label>
              <select
                value={createTemplate}
                onChange={(e) => setCreateTemplate(e.target.value)}
                style={{
                  width: "100%", padding: "7px 10px",
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-primary)",
                  fontSize: "0.85rem", fontFamily: "var(--font-ui)", outline: "none",
                  boxSizing: "border-box",
                }}
              >
                {STARTER_TEMPLATE_OPTIONS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} — {t.desc}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", color: "var(--quill-tertiary)", marginBottom: 4 }}>
                Description (optional)
              </label>
              <input
                type="text"
                placeholder="Imported from Overleaf…"
                value={zipDesc}
                onChange={(e) => setZipDesc(e.target.value)}
                style={{
                  width: "100%", padding: "7px 10px",
                  background: "var(--ctrl-bg)", border: "1px solid var(--ctrl-border)",
                  borderRadius: "var(--r-sm)", color: "var(--quill-primary)",
                  fontSize: "0.875rem", fontFamily: "var(--font-ui)", outline: "none",
                  boxSizing: "border-box",
                }}
              />
            </div>
            <div style={{ fontSize: "0.75rem", color: "var(--quill-muted)" }}>
              Automatically strips a single wrapping root folder, detects the main <code>.tex</code> file, and selects the compiler engine.
            </div>
            {importError && (
              <div style={{ fontSize: "0.8125rem", color: "var(--ink-danger)", padding: "6px 8px", background: "var(--ink-danger-dim)", borderRadius: "var(--r-sm)" }}>
                {importError}
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: 16, justifyContent: "flex-end" }}>
            <button className="btn-sm btn-ghost" onClick={() => setShowImportZip(false)}>Cancel</button>
            <button
              className="btn-sm"
              onClick={submitImportZip}
              disabled={importingZip || !zipFile || !zipName.trim()}
              style={{ background: "var(--lamp-dim)", borderColor: "rgba(200,169,110,0.3)", color: "var(--lamp)" }}
            >
              {importingZip ? "Importing…" : "Import Project"}
            </button>
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <Modal title={`Delete "${deleteTarget}"?`} onClose={() => setDeleteTarget(null)}>
          <p style={{ fontSize: "0.875rem", color: "var(--quill-secondary)", lineHeight: 1.65, margin: 0 }}>
            This will <strong>permanently delete</strong> the project <code>{deleteTarget}</code> and all its files
            from GitHub. This action cannot be undone.
          </p>
          {deleteError && (
            <div style={{ marginTop: 10, fontSize: "0.8125rem", color: "var(--ink-danger)", padding: "6px 8px", background: "var(--ink-danger-dim)", borderRadius: "var(--r-sm)" }}>
              {deleteError}
            </div>
          )}
          <div style={{ display: "flex", gap: 6, marginTop: 16, justifyContent: "flex-end" }}>
            <button className="btn-sm btn-ghost" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button
              className="btn-sm"
              onClick={submitDelete}
              disabled={deleting}
              style={{ background: "var(--ink-danger-dim)", borderColor: "rgba(176,82,82,0.3)", color: "var(--ink-danger)" }}
            >
              {deleting ? "Deleting…" : "Delete permanently"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
