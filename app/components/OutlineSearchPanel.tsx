"use client";

import React, { useMemo, useState } from "react";

interface OutlineEntry {
  id: string;
  line: number;
  level: number;
  kind: "section" | "frame" | "figure" | "table" | "label" | "mermaid";
  label: string;
}

interface OutlineTreeNode extends OutlineEntry {
  children: OutlineTreeNode[];
}

interface SearchMatch {
  file: string;
  line: number;
  text: string;
}

interface OutlineSearchPanelProps {
  project: string;
  activeFile: string | null;
  content: string;
  onJumpToLocation: (file: string, line: number) => void;
}

function parseDocumentOutline(content: string, filename: string | null): OutlineEntry[] {
  if (!content) return [];
  const entries: OutlineEntry[] = [];
  const lines = content.split("\n");
  const isMermaid = filename && /\.(mmd|mermaid)$/i.test(filename);

  if (isMermaid) {
    lines.forEach((raw, idx) => {
      const m = raw.trim().match(/^(subgraph\s+.+|flowchart\s+\S+|sequenceDiagram|classDiagram|erDiagram|stateDiagram(?:-v2)?)/);
      if (m) {
        entries.push({
          id: `mmd-${idx + 1}`,
          line: idx + 1,
          level: m[1].startsWith("subgraph") ? 1 : 0,
          kind: "mermaid",
          label: m[1],
        });
      }
    });
    return entries;
  }

  let sectionDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("%")) continue;

    const secMatch = trimmed.match(/^\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\{([^}]+)\}/);
    if (secMatch) {
      const depthMap: Record<string, number> = {
        part: 0,
        chapter: 0,
        section: 0,
        subsection: 1,
        subsubsection: 2,
        paragraph: 3,
      };
      sectionDepth = depthMap[secMatch[1]] ?? 0;
      entries.push({
        id: `sec-${i + 1}`,
        line: i + 1,
        level: sectionDepth,
        kind: "section",
        label: secMatch[2],
      });
      continue;
    }

    const frameMatch =
      trimmed.match(/^\\begin\{frame\}(?:\[[^\]]*\])?\{([^}]+)\}/) ||
      trimmed.match(/^\\frametitle\{([^}]+)\}/);
    if (frameMatch) {
      sectionDepth = 0;
      entries.push({
        id: `frm-${i + 1}`,
        line: i + 1,
        level: 0,
        kind: "frame",
        label: `Slide: ${frameMatch[1]}`,
      });
      continue;
    }

    const figMatch = trimmed.match(/^\\begin\{(figure|table)\}/);
    if (figMatch) {
      let caption = figMatch[1] === "figure" ? "Figure" : "Table";
      for (let j = i; j < Math.min(lines.length, i + 12); j++) {
        const cap = lines[j].match(/\\caption\{([^}]+)\}/);
        if (cap) {
          caption = `${figMatch[1] === "figure" ? "Fig" : "Table"}: ${cap[1]}`;
          break;
        }
      }
      entries.push({
        id: `flt-${i + 1}`,
        line: i + 1,
        level: sectionDepth + 1,
        kind: figMatch[1] === "figure" ? "figure" : "table",
        label: caption,
      });
      continue;
    }

    const lblMatch = trimmed.match(/\\label\{([^}]+)\}/);
    if (lblMatch && !trimmed.includes("\\caption")) {
      entries.push({
        id: `lbl-${i + 1}-${lblMatch[1]}`,
        line: i + 1,
        level: sectionDepth + 1,
        kind: "label",
        label: `#${lblMatch[1]}`,
      });
    }
  }

  return entries;
}

function buildOutlineTree(entries: OutlineEntry[]): OutlineTreeNode[] {
  const roots: OutlineTreeNode[] = [];
  const stack: OutlineTreeNode[] = [];

  for (const item of entries) {
    const node: OutlineTreeNode = { ...item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  }

  return roots;
}

function OutlineNodeRow({
  node,
  ancestorsHaveMoreSiblings,
  isLastSibling,
  depth,
  collapsed,
  onToggleCollapse,
  onJump,
}: {
  node: OutlineTreeNode;
  ancestorsHaveMoreSiblings: boolean[];
  isLastSibling: boolean;
  depth: number;
  collapsed: Set<string>;
  onToggleCollapse: (id: string) => void;
  onJump: (line: number) => void;
}) {
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsed.has(node.id);

  return (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "stretch",
          minHeight: 24,
          paddingRight: 6,
          cursor: "pointer",
          borderRadius: 4,
        }}
        className="outline-row-hover"
        onClick={() => onJump(node.line)}
        title={`${node.label} (line ${node.line})`}
      >
        {/* Vertical ancestor continuation lines (|) */}
        {ancestorsHaveMoreSiblings.map((hasMore, idx) => (
          <div
            key={idx}
            style={{
              width: 14,
              flexShrink: 0,
              position: "relative",
              display: "flex",
              justifyContent: "center",
            }}
          >
            {hasMore && (
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: 6,
                  width: 1,
                  background: "var(--rule-soft, #30363d)",
                }}
              />
            )}
          </div>
        ))}

        {/* Current branch connector (├──── or └────) */}
        <div
          style={{
            width: depth === 0 ? 12 : 16,
            flexShrink: 0,
            position: "relative",
          }}
        >
          {depth > 0 ? (
            <>
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: isLastSibling ? "50%" : 0,
                  left: 6,
                  width: 1,
                  background: "var(--rule-soft, #30363d)",
                }}
              />
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: "50%",
                  left: 6,
                  right: 1,
                  height: 1,
                  background: "var(--rule-soft, #30363d)",
                }}
              />
            </>
          ) : (
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                top: "50%",
                left: 2,
                right: 2,
                height: 1,
                background: "var(--lamp, #c8a96e)",
                opacity: 0.65,
              }}
            />
          )}
        </div>

        {/* Collapse / expand chevron for nodes with children */}
        {hasChildren ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(node.id);
            }}
            title={isCollapsed ? "Expand branch" : "Collapse branch"}
            style={{
              width: 14,
              border: "none",
              background: "transparent",
              color: "var(--quill-muted)",
              fontSize: "0.62rem",
              padding: 0,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            {isCollapsed ? "▸" : "▾"}
          </button>
        ) : (
          <span style={{ width: 6, flexShrink: 0 }} />
        )}

        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            padding: "2px 0",
          }}
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontSize: depth === 0 ? "0.78rem" : "0.74rem",
              fontWeight: node.kind === "section" && depth === 0 ? 600 : 400,
              color:
                node.kind === "label"
                  ? "var(--quill-muted)"
                  : node.kind === "figure" || node.kind === "table"
                    ? "#79c0ff"
                    : "var(--quill)",
            }}
          >
            {node.kind === "figure" ? "🖼 " : node.kind === "table" ? "⊞ " : node.kind === "frame" ? "▣ " : ""}
            {node.label}
          </span>
          <span style={{ fontSize: "0.66rem", color: "var(--quill-tertiary)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>
            :{node.line}
          </span>
        </div>
      </div>

      {hasChildren && !isCollapsed && (
        <div>
          {node.children.map((child, idx) => (
            <OutlineNodeRow
              key={child.id}
              node={child}
              ancestorsHaveMoreSiblings={depth === 0 ? [] : [...ancestorsHaveMoreSiblings, !isLastSibling]}
              isLastSibling={idx === node.children.length - 1}
              depth={depth + 1}
              collapsed={collapsed}
              onToggleCollapse={onToggleCollapse}
              onJump={onJump}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Sidebar panel offering an indented tree outline with connector lines and project-wide text/regex search.
 */
export default function OutlineSearchPanel({
  project,
  activeFile,
  content,
  onJumpToLocation,
}: OutlineSearchPanelProps) {
  const [subTab, setSubTab] = useState<"outline" | "search">("outline");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [isRegex, setIsRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);

  const outline = useMemo(() => parseDocumentOutline(content, activeFile), [content, activeFile]);
  const outlineTree = useMemo(() => buildOutlineTree(outline), [outline]);

  const handleToggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) {
      setMatches([]);
      setTotalMatches(0);
      setSearchError(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, isRegex, caseSensitive }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Search failed");
      }
      setMatches(data.matches || []);
      setTotalMatches(data.totalMatches || 0);
    } catch (err: any) {
      setSearchError(err.message);
    } finally {
      setSearching(false);
    }
  };

  const groupedMatches = useMemo(() => {
    const map = new Map<string, SearchMatch[]>();
    for (const m of matches) {
      const list = map.get(m.file) || [];
      list.push(m);
      map.set(m.file, list);
    }
    return Array.from(map.entries());
  }, [matches]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          gap: 4,
          padding: "6px 8px",
          borderBottom: "1px solid var(--border-subtle, #2d333b)",
          flexShrink: 0,
        }}
      >
        {(["outline", "search"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setSubTab(tab)}
            className={`btn-sm ${subTab === tab ? "btn-primary" : ""}`}
            style={{ flex: 1, fontSize: "0.73rem", padding: "3px 6px", textTransform: "capitalize" }}
          >
            {tab === "outline" ? `Outline (${outline.length})` : "Search"}
          </button>
        ))}
      </div>

      {subTab === "outline" ? (
        <div style={{ flex: 1, overflowY: "auto", padding: "6px 4px" }}>
          {!activeFile ? (
            <div style={{ padding: 12, fontSize: "0.78rem", color: "var(--quill-muted)" }}>
              Open a file to inspect its structure.
            </div>
          ) : outlineTree.length === 0 ? (
            <div style={{ padding: 12, fontSize: "0.78rem", color: "var(--quill-muted)" }}>
              No sections, frames, figures, or labels detected in {activeFile}.
            </div>
          ) : (
            outlineTree.map((rootNode, idx) => (
              <OutlineNodeRow
                key={rootNode.id}
                node={rootNode}
                ancestorsHaveMoreSiblings={[]}
                isLastSibling={idx === outlineTree.length - 1}
                depth={0}
                collapsed={collapsed}
                onToggleCollapse={handleToggleCollapse}
                onJump={(line) => activeFile && onJumpToLocation(activeFile, line)}
              />
            ))
          )}
        </div>
      ) : (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <form onSubmit={runSearch} style={{ padding: 8, borderBottom: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", gap: 4 }}>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search project…"
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: "4px 8px",
                  fontSize: "0.78rem",
                  borderRadius: 4,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--surface-input, #0d1117)",
                  color: "var(--quill)",
                }}
              />
              <button
                type="submit"
                className="btn-sm btn-primary"
                disabled={searching}
                style={{ fontSize: "0.72rem", padding: "3px 8px" }}
              >
                {searching ? "…" : "Go"}
              </button>
            </div>
            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
              <button
                type="button"
                className={`btn-sm ${caseSensitive ? "btn-primary" : ""}`}
                style={{ fontSize: "0.7rem", padding: "1px 6px" }}
                onClick={() => setCaseSensitive((v) => !v)}
                title="Match Case"
              >
                Aa
              </button>
              <button
                type="button"
                className={`btn-sm ${isRegex ? "btn-primary" : ""}`}
                style={{ fontSize: "0.7rem", padding: "1px 6px" }}
                onClick={() => setIsRegex((v) => !v)}
                title="Regular Expression"
              >
                .*
              </button>
              {totalMatches > 0 && (
                <span style={{ fontSize: "0.7rem", color: "var(--quill-muted)", marginLeft: "auto", alignSelf: "center" }}>
                  {totalMatches} hit{totalMatches === 1 ? "" : "s"}
                </span>
              )}
            </div>
          </form>

          <div style={{ flex: 1, overflowY: "auto", padding: 6 }}>
            {searchError && (
              <div style={{ color: "#f87171", fontSize: "0.76rem", padding: 6 }}>{searchError}</div>
            )}
            {!searchError && groupedMatches.length === 0 && !searching && (
              <div style={{ color: "var(--quill-muted)", fontSize: "0.76rem", padding: 8 }}>
                {query.trim() ? "No matches found." : "Enter text or regex and press Go."}
              </div>
            )}
            {groupedMatches.map(([file, items]) => (
              <div key={file} style={{ marginBottom: 10 }}>
                <div
                  style={{
                    fontSize: "0.72rem",
                    fontWeight: 600,
                    color: "var(--lamp, #c8a96e)",
                    padding: "2px 6px",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {file} ({items.length})
                </div>
                {items.map((m, i) => (
                  <button
                    key={`${file}-${m.line}-${i}`}
                    type="button"
                    onClick={() => onJumpToLocation(file, m.line)}
                    style={{
                      display: "block",
                      width: "100%",
                      textAlign: "left",
                      padding: "3px 8px",
                      border: "none",
                      background: "transparent",
                      color: "var(--quill-muted)",
                      fontSize: "0.74rem",
                      fontFamily: "var(--font-mono)",
                      cursor: "pointer",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={`Line ${m.line}: ${m.text}`}
                  >
                    <span style={{ color: "var(--quill-tertiary)", marginRight: 6 }}>{m.line}:</span>
                    <span style={{ color: "var(--quill)" }}>{m.text}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
