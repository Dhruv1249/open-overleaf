import * as fs from "fs";
import * as path from "path";
import * as net from "net";
import * as dns from "dns";
import { promisify } from "util";
import { commitPullAndPush, getProjectsDir, resolveSafePath, syncFromRemote } from "../git.ts";
import { detectEngineFromSource, detectMainTexFile } from "../../latex-engine.ts";
import { writeProjectSettings } from "../../project-settings.ts";
import { createTransferTicket } from "../../transfer-token.ts";
import { buildProjectZipBuffer, extractZipBuffer, normalizeExtractedZipEntries } from "../../zip.ts";
import type { ToolDefinition } from "../types.ts";

const dnsLookupAsync = promisify(dns.lookup);
const MAX_URL_FETCH_BYTES = 50 * 1024 * 1024;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map((n) => parseInt(n, 10));
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  return (
    lower === "::1" ||
    lower === "::" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe80") ||
    lower.startsWith("::ffff:127.") ||
    lower.startsWith("::ffff:10.") ||
    lower.startsWith("::ffff:192.168.")
  );
}

/**
 * Fetches binary content from a public HTTPS URL with SSRF private-network blocking and size limits.
 */
async function fetchSafeRemoteUrl(rawUrl: string): Promise<Buffer> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// URLs are permitted for remote asset fetching");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".local")) {
    throw new Error("Local/internal hostnames are blocked for remote asset fetching");
  }

  const { address } = await dnsLookupAsync(hostname);
  if (isPrivateIp(address)) {
    throw new Error(`Blocked remote asset fetch to private/loopback IP (${address})`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const resp = await fetch(parsed.toString(), { signal: controller.signal, redirect: "follow" });
    if (!resp.ok) {
      throw new Error(`Failed fetching URL (${resp.status} ${resp.statusText})`);
    }
    const contentLen = parseInt(resp.headers.get("content-length") || "0", 10);
    if (contentLen > MAX_URL_FETCH_BYTES) {
      throw new Error(`Remote asset exceeds maximum size limit (${MAX_URL_FETCH_BYTES} bytes)`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > MAX_URL_FETCH_BYTES) {
      throw new Error(`Remote asset exceeds maximum size limit (${MAX_URL_FETCH_BYTES} bytes)`);
    }
    return buf;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveAssetBytes(params: {
  sourceFilePath?: string | null;
  sourceUrl?: string | null;
  base64Content?: string | null;
}): Promise<Buffer> {
  if (params.sourceFilePath) {
    const resolvedSource = path.resolve(params.sourceFilePath);
    if (!fs.existsSync(resolvedSource)) {
      throw new Error(`Source file not found on MCP host: ${resolvedSource}`);
    }
    return fs.readFileSync(resolvedSource);
  }
  if (params.sourceUrl) {
    return await fetchSafeRemoteUrl(params.sourceUrl);
  }
  if (params.base64Content) {
    return Buffer.from(params.base64Content, "base64");
  }
  throw new Error("Provide one of sourceFilePath, sourceUrl, or base64Content (or use create_upload_ticket for direct HTTP multipart upload)");
}

export const assetToolDefinitions: ToolDefinition[] = [
  {
    name: "upload_project_asset",
    description: "Uploads a binary asset (image, PDF, graphic) into a project folder from an HTTPS URL (sourceUrl), MCP-host path (sourceFilePath), or base64Content, and commits to Git. For large files from a remote PC, prefer create_upload_ticket.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        targetPath: { type: "string", description: "Relative destination path within project (e.g. images/architecture.png)" },
        sourceUrl: { type: "string", description: "Public HTTPS URL to download the asset directly inside the container" },
        sourceFilePath: { type: "string", description: "Local disk path on the MCP host" },
        base64Content: { type: "string", description: "Optional raw base64 string for small inline assets" },
        deferPush: { type: "boolean", description: "Commit locally without waiting for remote SSH push (call sync_project_git afterwards)" },
      },
      required: ["projectName", "targetPath"],
    },
  },
  {
    name: "batch_upload_assets",
    description: "Uploads multiple binary assets into a project in a single atomic Git commit/push, avoiding sequential SSH round-trips.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        assets: {
          type: "array",
          description: "Assets to write",
          items: {
            type: "object",
            properties: {
              targetPath: { type: "string", description: "Relative destination path inside project" },
              sourceUrl: { type: "string", description: "Public HTTPS URL to fetch" },
              sourceFilePath: { type: "string", description: "Local disk path on MCP host" },
              base64Content: { type: "string", description: "Base64 bytes" },
            },
            required: ["targetPath"],
          },
        },
        commitMessage: { type: "string", description: "Optional Git commit message" },
        deferPush: { type: "boolean", description: "Commit locally without remote SSH push" },
      },
      required: ["projectName", "assets"],
    },
  },
  {
    name: "create_upload_ticket",
    description: "Generates a short-lived signed HTTPS upload URL and curl command so a remote agent/PC can stream large binary files or .zip archives directly over HTTP multipart without base64-encoding into LLM context.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        action: { type: "string", enum: ["upload", "import-zip"], description: "Upload type: single file ('upload') or archive extraction ('import-zip')" },
        targetPath: { type: "string", description: "Relative file path (for 'upload') or optional target subfolder (for 'import-zip')" },
        ttlSeconds: { type: "number", description: "Ticket lifetime in seconds (default: 600, max: 3600)" },
        publicBaseUrl: { type: "string", description: "Optional external base URL of Open-Overleaf to build the full upload URL" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "create_download_ticket",
    description: "Generates a short-lived signed HTTPS download URL for a project's ZIP archive, compiled PDF, or rendered page preview PNG.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        action: { type: "string", enum: ["export-zip", "download-pdf", "preview"], description: "Download artifact type" },
        targetPath: { type: "string", description: "Optional subfolder for export-zip" },
        mainFile: { type: "string", description: "Entry .tex file for download-pdf / preview (default: main.tex)" },
        includePdf: { type: "boolean", description: "Include compiled PDF in export-zip" },
        page: { type: "number", description: "Page number for preview" },
        dpi: { type: "number", description: "DPI for preview" },
        ttlSeconds: { type: "number", description: "Ticket lifetime in seconds (default: 600)" },
        publicBaseUrl: { type: "string", description: "Optional external base URL of Open-Overleaf" },
      },
      required: ["projectName", "action"],
    },
  },
  {
    name: "export_project_zip",
    description: "Packages a project (or subfolder) as a .zip archive (optionally including compiled PDF) and returns a signed download URL (plus optional local destination copy or base64).",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        subPath: { type: "string", description: "Optional subfolder to export" },
        includePdf: { type: "boolean", description: "Include compiled PDF if present (default: false)" },
        includeArtifacts: { type: "boolean", description: "Include TeX auxiliary artifacts (default: false)" },
        destinationPath: { type: "string", description: "Optional local path on MCP host to write the .zip" },
        returnBase64: { type: "boolean", description: "Include base64 zip bytes in response (default: false)" },
        publicBaseUrl: { type: "string", description: "Optional external base URL of Open-Overleaf" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "import_project_zip",
    description: "Extracts a .zip archive into an existing or new project in a single atomic Git commit (from sourceUrl, sourceFilePath, or base64Content).",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Target project name (created automatically if createProject=true)" },
        createProject: { type: "boolean", description: "Create as a new project and auto-detect mainFile/engine (default: false)" },
        targetDir: { type: "string", description: "Optional subdirectory inside project to extract into" },
        stripRoot: { type: "boolean", description: "Strip single shared wrapping directory in archive (default: true)" },
        overwrite: { type: "boolean", description: "Overwrite existing files (default: true)" },
        sourceUrl: { type: "string", description: "Public HTTPS URL of the .zip archive" },
        sourceFilePath: { type: "string", description: "Local .zip path on MCP host" },
        base64Content: { type: "string", description: "Base64-encoded .zip archive" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "sync_project_git",
    description: "Synchronizes the projects Git repository with origin remote (pulls commits pushed from external local clones and pushes any deferred local commits).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

export async function handleAssetTool(name: string, args: Record<string, any>): Promise<any> {
  if (name === "upload_project_asset") {
    const projectName = String(args?.projectName);
    const targetRelativePath = String(args?.targetPath);
    const deferPush = Boolean(args?.deferPush);

    const fileBuffer = await resolveAssetBytes({
      sourceFilePath: args?.sourceFilePath ? String(args.sourceFilePath) : null,
      sourceUrl: args?.sourceUrl ? String(args.sourceUrl) : null,
      base64Content: (args?.base64Content || args?.contentBase64)
        ? String(args.base64Content || args.contentBase64)
        : null,
    });

    const absoluteTargetPath = resolveSafePath(projectName, targetRelativePath);
    fs.mkdirSync(path.dirname(absoluteTargetPath), { recursive: true });
    fs.writeFileSync(absoluteTargetPath, fileBuffer);

    const compileWorkPath = path.join("/tmp/oo-compile", projectName, targetRelativePath);
    try {
      fs.mkdirSync(path.dirname(compileWorkPath), { recursive: true });
      fs.writeFileSync(compileWorkPath, fileBuffer);
    } catch {}

    await commitPullAndPush(`feat: add asset ${targetRelativePath} in ${projectName}`, undefined, { deferPush });

    return {
      success: true,
      message: `Successfully uploaded asset to ${targetRelativePath} in project ${projectName}`,
      targetPath: targetRelativePath,
      sizeBytes: fileBuffer.length,
    };
  }

  if (name === "batch_upload_assets") {
    const projectName = String(args?.projectName);
    const assets = args?.assets;
    const deferPush = Boolean(args?.deferPush);
    if (!Array.isArray(assets) || assets.length === 0) {
      throw new Error("assets array must be provided and non-empty");
    }

    const uploaded: Array<{ targetPath: string; sizeBytes: number }> = [];
    for (const item of assets) {
      const targetRelativePath = String(item.targetPath);
      const buf = await resolveAssetBytes({
        sourceFilePath: item.sourceFilePath ? String(item.sourceFilePath) : null,
        sourceUrl: item.sourceUrl ? String(item.sourceUrl) : null,
        base64Content: (item.base64Content || item.contentBase64)
          ? String(item.base64Content || item.contentBase64)
          : null,
      });

      const absPath = resolveSafePath(projectName, targetRelativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, buf);

      const compileWorkPath = path.join("/tmp/oo-compile", projectName, targetRelativePath);
      try {
        fs.mkdirSync(path.dirname(compileWorkPath), { recursive: true });
        fs.writeFileSync(compileWorkPath, buf);
      } catch {}

      uploaded.push({ targetPath: targetRelativePath, sizeBytes: buf.length });
    }

    const commitMsg = String(args?.commitMessage || `feat: batch upload ${uploaded.length} asset(s) in ${projectName}`);
    await commitPullAndPush(commitMsg, undefined, { deferPush });

    return {
      success: true,
      uploadedCount: uploaded.length,
      assets: uploaded,
    };
  }

  if (name === "create_upload_ticket") {
    const projectName = String(args?.projectName);
    const action = args?.action === "import-zip" ? "import-zip" : "upload";
    const targetPath = args?.targetPath ? String(args.targetPath) : undefined;
    if (action === "upload" && !targetPath) {
      throw new Error("targetPath is required when action='upload'");
    }
    resolveSafePath(projectName, targetPath || ".");

    const ttlSeconds = args?.ttlSeconds ? Number(args.ttlSeconds) : 600;
    const { ticket, expiresAt } = createTransferTicket(
      { project: projectName, action, targetPath },
      ttlSeconds
    );
    const baseUrl = (args?.publicBaseUrl ? String(args.publicBaseUrl) : process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    const transferPath = `/api/transfer/${ticket}`;
    const uploadUrl = baseUrl ? `${baseUrl}${transferPath}` : transferPath;

    return {
      success: true,
      action,
      projectName,
      targetPath,
      uploadPath: transferPath,
      uploadUrl,
      expiresAt,
      curlExample: `curl -F "file=@/path/to/local/file" "${uploadUrl}"`,
    };
  }

  if (name === "create_download_ticket") {
    const projectName = String(args?.projectName);
    const action = String(args?.action || "export-zip");
    if (action !== "export-zip" && action !== "download-pdf" && action !== "preview") {
      throw new Error("action must be 'export-zip', 'download-pdf', or 'preview'");
    }
    resolveSafePath(projectName, ".");

    const ttlSeconds = args?.ttlSeconds ? Number(args.ttlSeconds) : 600;
    const { ticket, expiresAt } = createTransferTicket(
      {
        project: projectName,
        action,
        targetPath: args?.targetPath ? String(args.targetPath) : undefined,
        mainFile: args?.mainFile ? String(args.mainFile) : undefined,
        includePdf: Boolean(args?.includePdf),
        page: args?.page ? Number(args.page) : undefined,
        dpi: args?.dpi ? Number(args.dpi) : undefined,
      },
      ttlSeconds
    );
    const baseUrl = (args?.publicBaseUrl ? String(args.publicBaseUrl) : process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    const transferPath = `/api/transfer/${ticket}`;
    const downloadUrl = baseUrl ? `${baseUrl}${transferPath}` : transferPath;

    return {
      success: true,
      action,
      projectName,
      downloadPath: transferPath,
      downloadUrl,
      expiresAt,
      curlExample: `curl -L -o output "${downloadUrl}"`,
    };
  }

  if (name === "export_project_zip") {
    const projectName = String(args?.projectName);
    const subPath = args?.subPath ? String(args.subPath) : undefined;
    const includePdf = Boolean(args?.includePdf);
    const includeArtifacts = Boolean(args?.includeArtifacts);
    const returnBase64 = Boolean(args?.returnBase64);
    const destinationPath = args?.destinationPath ? String(args.destinationPath) : null;

    const projectDir = resolveSafePath(projectName, ".");
    if (!fs.existsSync(projectDir)) {
      throw new Error(`Project not found: ${projectName}`);
    }

    const pdfCandidate = path.join("/tmp/oo-compile", projectName, "main.pdf");
    const { buffer, fileCount } = buildProjectZipBuffer({
      projectDir,
      projectName,
      subPath,
      includePdf,
      includeArtifacts,
      compiledPdfPath: includePdf && fs.existsSync(pdfCandidate) ? pdfCandidate : null,
    });

    const { ticket, expiresAt } = createTransferTicket({
      project: projectName,
      action: "export-zip",
      targetPath: subPath,
      includePdf,
    });
    const baseUrl = (args?.publicBaseUrl ? String(args.publicBaseUrl) : process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    const downloadPath = `/api/transfer/${ticket}`;
    const downloadUrl = baseUrl ? `${baseUrl}${downloadPath}` : downloadPath;

    let exportedPath: string | undefined;
    if (destinationPath) {
      exportedPath = path.resolve(destinationPath);
      fs.mkdirSync(path.dirname(exportedPath), { recursive: true });
      fs.writeFileSync(exportedPath, buffer);
    }

    return {
      success: true,
      projectName,
      fileCount,
      sizeBytes: buffer.length,
      downloadPath,
      downloadUrl,
      expiresAt,
      ...(exportedPath ? { exportedPath } : {}),
      ...(returnBase64 ? { base64Data: buffer.toString("base64") } : {}),
    };
  }

  if (name === "import_project_zip") {
    const projectName = String(args?.projectName);
    const createProject = Boolean(args?.createProject);
    const targetDir = args?.targetDir ? String(args.targetDir).replace(/^\/+|\/+$/g, "") : "";
    const stripRoot = args?.stripRoot !== false;
    const overwrite = args?.overwrite !== false;

    const zipBuffer = await resolveAssetBytes({
      sourceFilePath: args?.sourceFilePath ? String(args.sourceFilePath) : null,
      sourceUrl: args?.sourceUrl ? String(args.sourceUrl) : null,
      base64Content: (args?.base64Content || args?.contentBase64)
        ? String(args.base64Content || args.contentBase64)
        : null,
    });

    const projectDir = resolveSafePath(projectName, ".");
    if (createProject && fs.existsSync(projectDir)) {
      throw new Error(`Project '${projectName}' already exists`);
    }

    const rawEntries = extractZipBuffer(zipBuffer);
    const normalized = normalizeExtractedZipEntries(rawEntries, { stripSingleRoot: stripRoot });
    if (normalized.length === 0) {
      throw new Error("ZIP archive contains no valid files");
    }

    const written: string[] = [];
    for (const entry of normalized) {
      const relPath = targetDir ? `${targetDir}/${entry.path}` : entry.path;
      const absTarget = resolveSafePath(projectName, relPath);
      if (!overwrite && fs.existsSync(absTarget)) continue;
      fs.mkdirSync(path.dirname(absTarget), { recursive: true });
      fs.writeFileSync(absTarget, entry.data);

      const compileWorkPath = path.join("/tmp/oo-compile", projectName, relPath);
      try {
        fs.mkdirSync(path.dirname(compileWorkPath), { recursive: true });
        fs.writeFileSync(compileWorkPath, entry.data);
      } catch {}
      written.push(relPath);
    }

    let detectedMain: string | undefined;
    let detectedEngine: string | undefined;
    if (createProject && !fs.existsSync(path.join(projectDir, ".overleaf.json"))) {
      detectedMain = detectMainTexFile(projectDir);
      detectedEngine = detectEngineFromSource(projectDir, detectedMain) || "auto";
      writeProjectSettings(
        projectName,
        {
          engine: detectedEngine,
          compileTarget: "root",
          mainFile: detectedMain,
          rootFile: detectedMain,
        },
        getProjectsDir()
      );
    }

    await commitPullAndPush(`feat: import ${written.length} file(s) from zip into ${projectName}`);

    return {
      success: true,
      projectName,
      importedCount: written.length,
      files: written,
      ...(detectedMain ? { mainFile: detectedMain, engine: detectedEngine } : {}),
    };
  }

  if (name === "sync_project_git") {
    return await syncFromRemote();
  }

  throw new Error(`Unknown asset tool: ${name}`);
}
