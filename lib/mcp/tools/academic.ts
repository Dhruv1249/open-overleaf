import * as fs from "fs";
import * as path from "path";
import { commitPullAndPush, getProjectsDir, resolveSafePath } from "../git.ts";
import { createProjectFromTemplateOrClone, type StarterTemplateId } from "../../project-templates.ts";
import { appendBibtexIfMissing, fetchBibtexEntry } from "../../bibtex-helper.ts";
import { auditLatexProject } from "../../project-audit.ts";
import { readProjectSettings } from "../../project-settings.ts";
import { compileDiffPdf } from "../../latex-diff.ts";
import { buildArxivSubmissionBundle } from "../../arxiv-bundler.ts";
import { createTransferTicket } from "../../transfer-token.ts";
import type { ToolDefinition } from "../types.ts";

export const academicToolDefinitions: ToolDefinition[] = [
  {
    name: "clone_project",
    description:
      "Creates a new LaTeX project from a curated starter template (blank, article, ieee, llncs, beamer, resume) OR clones an existing project cleanly without compiled build artifacts.",
    inputSchema: {
      type: "object",
      properties: {
        targetName: { type: "string", description: "Name of the new LaTeX project to create" },
        sourceProject: { type: "string", description: "Optional existing project name to clone from" },
        template: {
          type: "string",
          enum: ["blank", "article", "ieee", "llncs", "beamer", "resume"],
          description: "Starter template ID when sourceProject is omitted (default: blank)",
        },
        description: { type: "string", description: "Optional project description" },
      },
      required: ["targetName"],
    },
  },
  {
    name: "fetch_doi_bibtex",
    description:
      "Fetches a BibTeX entry from a DOI (10.xxxx/...) or arXiv identifier/URL (e.g. arXiv:2301.00001 or https://arxiv.org/abs/...) and optionally appends it cleanly to references.bib (deduplicated by citation key).",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        identifier: { type: "string", description: "DOI, doi.org URL, arXiv ID, or arxiv.org URL" },
        bibFile: { type: "string", description: "Target .bib file path relative to project root (default: references.bib)" },
        append: { type: "boolean", description: "Append entry to bibFile if key not already present (default: true)" },
      },
      required: ["projectName", "identifier"],
    },
  },
  {
    name: "audit_project",
    description:
      "Runs pre-flight static & build-log checks across a LaTeX project: detects missing images/inputs/bib files, undefined \\cite{} keys, undefined \\ref{}/\\eqref{} labels, unused .bib entries, and Overfull boxes.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        mainFile: { type: "string", description: "Main .tex entry file (defaults to project settings or main.tex)" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "generate_diff_pdf",
    description:
      "Generates a redline PDF comparing two Git revisions of a .tex file using latexdiff and saves it for preview at /api/projects/<project>/diff-pdf.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        oldSha: { type: "string", description: "Older Git commit SHA or tag (e.g. HEAD~1 or checkpoint tag)" },
        newSha: { type: "string", description: "Newer Git commit SHA or 'WORKING' for current workspace (default: WORKING)" },
        filePath: { type: "string", description: "Relative .tex file path (defaults to mainFile)" },
      },
      required: ["projectName", "oldSha"],
    },
  },
  {
    name: "create_share_link",
    description:
      "Generates a signed read-only /share/<ticket> link for reviewing the compiled PDF ('pdf') or full read-only source + PDF ('project').",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        mode: { type: "string", enum: ["pdf", "project"], description: "Share mode: 'pdf' or 'project' (default: project)" },
        expiresInHours: { type: "number", description: "Expiration in hours (1 to 720, default: 168 / 7 days)" },
        mainFile: { type: "string", description: "Optional entry .tex file override" },
        publicBaseUrl: { type: "string", description: "Optional public base URL (defaults to PUBLIC_BASE_URL env)" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "export_arxiv_bundle",
    description:
      "Builds a clean arXiv/camera-ready submission .zip containing .tex sources, compiled .bbl, style/class files, and referenced figures (excluding .bib/.aux/.log/.mmd), optionally stripping draft comments.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        mainFile: { type: "string", description: "Root .tex file (defaults to settings rootFile/mainFile)" },
        stripComments: { type: "boolean", description: "Strip % draft comments (default: false)" },
        destinationPath: { type: "string", description: "Optional local path to save the submission .zip" },
      },
      required: ["projectName"],
    },
  },
];

export async function handleAcademicTool(name: string, args: Record<string, any>): Promise<any> {
  const repoRoot = getProjectsDir();

  if (name === "clone_project") {
    const rawTarget = String(args?.targetName || "");
    const safeName = rawTarget.trim().replace(/[^a-zA-Z0-9_\-. ]/g, "").trim();
    if (!safeName) {
      throw new Error("targetName must be a valid non-empty project name");
    }
    const targetDir = resolveSafePath(safeName, ".");
    if (fs.existsSync(targetDir)) {
      throw new Error(`Project "${safeName}" already exists`);
    }

    const sourceProject = args?.sourceProject ? String(args.sourceProject).trim() : undefined;
    if (sourceProject) {
      const sourceDir = resolveSafePath(sourceProject, ".");
      if (!fs.existsSync(sourceDir)) {
        throw new Error(`Source project "${sourceProject}" not found`);
      }
    }

    const templateId = (args?.template ? String(args.template).trim() : "blank") as StarterTemplateId;
    const description = args?.description ? String(args.description).trim() : "";

    const result = createProjectFromTemplateOrClone({
      repoRoot,
      targetName: safeName,
      sourceProject,
      templateId,
      description,
    });

    await commitPullAndPush(
      sourceProject ? `feat: clone project ${sourceProject} -> ${safeName}` : `feat: create ${templateId} project ${safeName}`
    );

    return {
      success: true,
      projectName: safeName,
      sourceProject: sourceProject || null,
      template: sourceProject ? null : templateId,
      ...result,
    };
  }

  if (name === "fetch_doi_bibtex") {
    const projectName = String(args?.projectName);
    const identifier = String(args?.identifier || "").trim();
    const bibFile = args?.bibFile ? String(args.bibFile).replace(/^\/+/, "") : "references.bib";
    const append = args?.append !== false;

    const entry = await fetchBibtexEntry(identifier);
    const bibAbsPath = resolveSafePath(projectName, bibFile);

    let added = false;
    if (append) {
      const existing = fs.existsSync(bibAbsPath) ? fs.readFileSync(bibAbsPath, "utf-8") : "";
      const merged = appendBibtexIfMissing(existing, entry.bibtex, entry.citationKey);
      added = merged.added;
      if (merged.added) {
        fs.mkdirSync(path.dirname(bibAbsPath), { recursive: true });
        fs.writeFileSync(bibAbsPath, merged.content, "utf-8");
        await commitPullAndPush(`feat: add citation ${entry.citationKey} to ${bibFile} in ${projectName}`);
      }
    }

    return {
      success: true,
      projectName,
      bibFile,
      added,
      citeCommand: `\\cite{${entry.citationKey}}`,
      ...entry,
    };
  }

  if (name === "audit_project") {
    const projectName = String(args?.projectName);
    const projectDir = resolveSafePath(projectName, ".");
    const settings = readProjectSettings(projectName, repoRoot);
    const mainFile = args?.mainFile ? String(args.mainFile) : settings?.mainFile || "main.tex";

    const report = auditLatexProject({
      projectDir,
      projectName,
      mainFile,
      compileDir: `/tmp/oo-compile/${projectName}`,
    });

    return {
      success: true,
      ...report,
    };
  }

  if (name === "generate_diff_pdf") {
    const projectName = String(args?.projectName);
    const oldSha = String(args?.oldSha || "").trim();
    const newSha = args?.newSha ? String(args.newSha).trim() : "WORKING";
    const projectDir = resolveSafePath(projectName, ".");
    const settings = readProjectSettings(projectName, repoRoot);
    const mainFile = (settings?.rootFile || settings?.mainFile || "main.tex").replace(/^\/+/, "");
    const filePath = (args?.filePath ? String(args.filePath) : mainFile).replace(/^\/+/, "");

    if (!oldSha || !/^[a-zA-Z0-9._\-/~^]+$/.test(oldSha)) {
      throw new Error("Valid oldSha revision is required");
    }
    if (newSha !== "WORKING" && !/^[a-zA-Z0-9._\-/~^]+$/.test(newSha)) {
      throw new Error("Invalid newSha revision");
    }

    const result = await compileDiffPdf({
      repoRoot,
      projectDir,
      projectName,
      oldSha,
      newSha,
      filePath,
      mainFile,
      projectSettings: settings,
    });

    return {
      success: true,
      projectName,
      filePath,
      oldSha,
      newSha,
      engine: result.engine,
      diffMethod: result.diffMethod,
      compiledEntry: result.compiledEntry,
      diffPdfPath: result.diffPdfPath,
      sizeBytes: result.sizeBytes,
      webViewerPath: `/api/projects/${encodeURIComponent(projectName)}/diff-pdf`,
    };
  }

  if (name === "create_share_link") {
    const projectName = String(args?.projectName);
    const projectDir = resolveSafePath(projectName, ".");
    if (!fs.existsSync(projectDir)) {
      throw new Error(`Project "${projectName}" not found`);
    }

    const mode = args?.mode === "pdf" ? "share-pdf" : "share-project";
    const expiresInHours = Math.min(Math.max(Number(args?.expiresInHours) || 168, 1), 720);
    const settings = readProjectSettings(projectName, repoRoot);
    const mainFile = args?.mainFile ? String(args.mainFile) : settings?.mainFile || "main.tex";

    const { ticket, expiresAt } = createTransferTicket(
      { project: projectName, action: mode, mainFile },
      expiresInHours * 3600
    );

    const baseUrl = (args?.publicBaseUrl ? String(args.publicBaseUrl) : process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    const sharePath = `/share/${ticket}`;
    const shareUrl = baseUrl ? `${baseUrl}${sharePath}` : sharePath;
    const rawPdfPath = `/api/transfer/${ticket}${mode === "share-project" ? "?pdf=1" : ""}`;
    const rawPdfUrl = baseUrl ? `${baseUrl}${rawPdfPath}` : rawPdfPath;

    return {
      success: true,
      projectName,
      mode,
      ticket,
      sharePath,
      shareUrl,
      rawPdfUrl,
      expiresInHours,
      expiresAt,
    };
  }

  if (name === "export_arxiv_bundle") {
    const projectName = String(args?.projectName);
    const projectDir = resolveSafePath(projectName, ".");
    const settings = readProjectSettings(projectName, repoRoot);
    const mainFile = args?.mainFile ? String(args.mainFile) : settings?.rootFile || settings?.mainFile || "main.tex";
    const stripComments = Boolean(args?.stripComments);

    const bundle = buildArxivSubmissionBundle({
      projectDir,
      projectName,
      mainFile,
      compileDir: `/tmp/oo-compile/${projectName}`,
      stripComments,
    });

    let savedPath: string | null = null;
    if (args?.destinationPath) {
      const dest = path.resolve(String(args.destinationPath));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bundle.buffer);
      savedPath = dest;
    }

    return {
      success: true,
      projectName,
      filename: bundle.filename,
      sizeBytes: bundle.buffer.length,
      includedCount: bundle.includedFiles.length,
      includedFiles: bundle.includedFiles,
      hasBbl: bundle.hasBbl,
      savedPath,
      downloadEndpoint: `/api/projects/${encodeURIComponent(projectName)}/export-arxiv${stripComments ? "?stripComments=1" : ""}`,
    };
  }

  throw new Error(`Unknown academic tool: ${name}`);
}
