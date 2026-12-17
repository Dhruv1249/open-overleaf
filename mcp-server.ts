import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { fileURLToPath } from "url";
import { ensureRepoCloned, getProjectsDir, listLocalFilesRecursively, resolveSafePath, syncFromRemote } from "./lib/mcp/git.ts";
import { allToolDefinitions, executeTool } from "./lib/mcp/registry.ts";
import { promptDefinitions, handleGetPrompt } from "./lib/mcp/prompts.ts";

const MCP_PORT = parseInt(process.env.MCP_PORT || "3202", 10);

/**
 * Executes a tool by delegating to the modularized MCP registry.
 */
export async function executeMCPTool(name: string, toolArguments: Record<string, any>): Promise<any> {
  return await executeTool(name, toolArguments || {});
}

function getResourceMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".tex": "text/x-tex",
    ".bib": "text/x-bibtex",
    ".cls": "text/x-tex",
    ".sty": "text/x-tex",
    ".log": "text/plain",
    ".md": "text/markdown",
    ".json": "application/json",
  };
  return map[ext] || "application/octet-stream";
}

function isBinaryMime(mimeType: string): boolean {
  return mimeType === "application/pdf" || mimeType.startsWith("image/") || mimeType === "application/octet-stream";
}

/**
 * Instantiates and configures the MCP Server instance with tools, prompts, and resources.
 */
export function createMCPServer(): Server {
  const serverInstance = new Server(
    { name: "open-overleaf-mcp-server", version: "2.2.0" },
    {
      capabilities: {
        tools: {},
        prompts: {},
        resources: {},
      },
      instructions: [
        "Open-Overleaf LaTeX MCP Server (Job-cruiser Ecosystem).",
        "Always call get_user_profile before drafting/tailoring resumes or cover letters.",
        "Profile & Quick Fill files under {projectName}/profile/:",
        "- profile/PROFILE.md: Human/LLM-readable candidate experience bank + Quick Fill summary (derived; regenerated on sync).",
        "- profile/profile.json: Canonical 2-way synced candidate profile JSON (name, contact, links, summary, skills, experiences, projects, education, achievements, certifications, research_patents, open_source_contributions, and embedded custom_form_answers).",
        "- profile/quick_fill.json: Canonical 2-way synced Quick Fill custom form answers JSON (work_authorization, visa_sponsorship, notice_period, expected_salary, current_salary, willing_to_relocate, custom_fields, field_overrides, deleted_field_ids).",
        "- profile/profile_vars.tex: Derived LaTeX variable macros (\\candidateName, \\candidateEmail, etc.).",
        "2-Way Sync Rules: Editing profile/profile.json or profile/quick_fill.json in Open-Overleaf syncs back to Job-cruiser DB on next auto-sync or GET /api/preferences / POST /api/overleaf/sync-profile (newest timestamp wins on conflict). Do not edit PROFILE.md or profile_vars.tex as source of truth; edit profile.json or quick_fill.json instead. Use get_user_profile(format='json', section='quick_fill') to inspect Quick Fill answers.",
      ].join("\n"),
    }
  );

  serverInstance.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: allToolDefinitions,
    };
  });

  serverInstance.setRequestHandler(ListPromptsRequestSchema, async () => {
    return {
      prompts: promptDefinitions,
    };
  });

  serverInstance.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: promptArgs } = request.params;
    return handleGetPrompt(name, promptArgs);
  });

  serverInstance.setRequestHandler(ListResourcesRequestSchema, async () => {
    const projectsDir = getProjectsDir();
    const resources: Array<{ uri: string; name: string; mimeType: string; description?: string }> = [];

    if (fs.existsSync(projectsDir)) {
      const projects = fs.readdirSync(projectsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => d.name);

      for (const proj of projects) {
        const files = listLocalFilesRecursively(path.join(projectsDir, proj), "");
        for (const f of files) {
          if (f.isDirectory) continue;
          resources.push({
            uri: `overleaf://${encodeURIComponent(proj)}/${f.path}`,
            name: `${proj}/${f.path}`,
            mimeType: getResourceMimeType(f.path),
          });
        }
        const compileDir = path.join("/tmp/oo-compile", proj);
        if (fs.existsSync(compileDir)) {
          for (const entry of fs.readdirSync(compileDir)) {
            if (entry.toLowerCase().endsWith(".pdf")) {
              resources.push({
                uri: `overleaf://${encodeURIComponent(proj)}/.compiled/${entry}`,
                name: `${proj}/.compiled/${entry}`,
                mimeType: "application/pdf",
                description: "Compiled PDF output",
              });
            }
          }
        }
      }
    }

    return { resources };
  });

  serverInstance.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri;
    if (!uri.startsWith("overleaf://")) {
      throw new Error(`Unsupported resource URI scheme: ${uri}`);
    }
    const remainder = uri.slice("overleaf://".length);
    const slashIdx = remainder.indexOf("/");
    if (slashIdx === -1) {
      throw new Error(`Invalid resource URI: ${uri}`);
    }
    const projectName = decodeURIComponent(remainder.slice(0, slashIdx));
    const relPath = remainder.slice(slashIdx + 1);

    let targetPath: string;
    if (relPath.startsWith(".compiled/")) {
      const pdfName = path.basename(relPath.slice(".compiled/".length));
      resolveSafePath(projectName, ".");
      targetPath = path.join("/tmp/oo-compile", projectName, pdfName);
    } else {
      targetPath = resolveSafePath(projectName, relPath);
    }

    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      throw new Error(`Resource not found: ${uri}`);
    }

    const mimeType = getResourceMimeType(targetPath);
    if (isBinaryMime(mimeType)) {
      const blob = fs.readFileSync(targetPath).toString("base64");
      return { contents: [{ uri, mimeType, blob }] };
    }
    const text = fs.readFileSync(targetPath, "utf-8");
    return { contents: [{ uri, mimeType, text }] };
  });

  serverInstance.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: toolArguments } = request.params;
    try {
      const resultData = await executeMCPTool(name, toolArguments || {});
      if (resultData && Array.isArray(resultData._mcpContent)) {
        return { content: resultData._mcpContent };
      }
      return { content: [{ type: "text", text: JSON.stringify(resultData) }] };
    } catch (handlerError: any) {
      return {
        content: [{ type: "text", text: `Error executing tool ${name}: ${handlerError.message}` }],
        isError: true,
      };
    }
  });

  return serverInstance;
}

function getEffectiveMCPToken(): string {
  if (process.env.OVERLEAF_MCP_TOKEN) {
    return process.env.OVERLEAF_MCP_TOKEN;
  }
  const secretString = process.env.OVERLEAF_MCP_SECRET || process.env.SESSION_SECRET;
  if (!secretString) {
    throw new Error("Neither OVERLEAF_MCP_TOKEN nor SESSION_SECRET is configured");
  }
  const ghClientSecret = process.env.GITHUB_CLIENT_SECRET || "";
  const ghHash = ghClientSecret
    ? crypto.createHash("sha256").update(ghClientSecret).digest("hex")
    : "";
  const repoName = process.env.GITHUB_SINGLE_REPO_NAME || "overleaf-projects";
  return crypto.createHash("sha256").update(`${secretString}:${ghHash}:${repoName}`).digest("hex");
}

const activeSseTransportsMap = new Map<string, SSEServerTransport>();
const activeStreamableTransportsMap = new Map<string, StreamableHTTPServerTransport>();

/**
 * Handles incoming HTTP requests for REST tool execution, SSE, and Streamable HTTP transports.
 */
export async function handleHttpRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse
): Promise<void> {
  const requestUrl = request.url || "/";
  const parsedUrl = new URL(requestUrl, `http://${request.headers.host || "localhost"}`);
  const normalizedPathname = parsedUrl.pathname;

  try {
    const authorizationHeader = (request.headers["authorization"] || "").trim();
    if (!authorizationHeader.startsWith("Bearer ")) {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Unauthorized: Missing Bearer token" }));
      return;
    }
    const incomingToken = authorizationHeader.slice(7).trim();
    let isAuthorized = false;

    try {
      isAuthorized = incomingToken === getEffectiveMCPToken();
    } catch { }

    if (!isAuthorized && process.env.OVERLEAF_MCP_TOKEN) {
      isAuthorized = incomingToken === process.env.OVERLEAF_MCP_TOKEN.trim();
    }
    if (!isAuthorized && process.env.SESSION_SECRET) {
      isAuthorized = incomingToken === process.env.SESSION_SECRET.trim();
    }
    if (!isAuthorized && process.env.OVERLEAF_MCP_SECRET) {
      isAuthorized = incomingToken === crypto.createHash("sha256").update(process.env.OVERLEAF_MCP_SECRET.trim()).digest("hex");
    }
    if (!isAuthorized && process.env.SESSION_SECRET) {
      isAuthorized = incomingToken === crypto.createHash("sha256").update(process.env.SESSION_SECRET.trim()).digest("hex");
    }

    if (!isAuthorized) {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Unauthorized MCP access: invalid token" }));
      return;
    }
  } catch (authError: any) {
    response.writeHead(500, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: authError.message || "MCP authentication error" }));
    return;
  }

  if (request.method === "POST" && normalizedPathname === "/api/mcp/tool") {
    let requestBodyRaw = "";
    request.on("data", (chunk) => { requestBodyRaw += chunk; });
    request.on("end", async () => {
      try {
        const parsedBody = JSON.parse(requestBodyRaw);
        const resultData = await executeMCPTool(parsedBody.tool, parsedBody.arguments || {});
        const sanitized = resultData && typeof resultData === "object" && "_mcpContent" in resultData
          ? (() => {
              const { _mcpContent, ...rest } = resultData;
              return rest;
            })()
          : resultData;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ success: true, result: sanitized }));
      } catch (postError: any) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ success: false, error: postError.message }));
      }
    });
    return;
  }

  if (request.method === "POST" && normalizedPathname.startsWith("/message")) {
    const sessionId = parsedUrl.searchParams.get("sessionId");
    if (sessionId && activeSseTransportsMap.has(sessionId)) {
      await activeSseTransportsMap.get(sessionId)!.handlePostMessage(request, response);
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Session not found" }));
    return;
  }

  const isMcpEndpoint =
    normalizedPathname === "/sse" ||
    normalizedPathname === "/mcp" ||
    normalizedPathname === "/";

  if (isMcpEndpoint) {
    const incomingSessionId = (request.headers["mcp-session-id"] as string | undefined)?.trim();

    if (incomingSessionId) {
      const existingTransport = activeStreamableTransportsMap.get(incomingSessionId);
      if (!existingTransport) {
        response.writeHead(404, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null }));
        return;
      }
      await existingTransport.handleRequest(request, response);
      return;
    }

    if (request.method === "GET" && (request.headers["accept"] || "").includes("text/event-stream")) {
      const sseTransport = new SSEServerTransport("/message", response);
      activeSseTransportsMap.set(sseTransport.sessionId, sseTransport);
      sseTransport.onclose = () => { activeSseTransportsMap.delete(sseTransport.sessionId); };
      const sessionServerInstance = createMCPServer();
      await sessionServerInstance.connect(sseTransport);
      return;
    }

    if (request.method === "POST") {
      const streamableTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (newSessionId: string) => {
          activeStreamableTransportsMap.set(newSessionId, streamableTransport);
        },
      });
      streamableTransport.onclose = () => {
        if (streamableTransport.sessionId) {
          activeStreamableTransportsMap.delete(streamableTransport.sessionId);
        }
      };
      const sessionServerInstance = createMCPServer();
      await sessionServerInstance.connect(streamableTransport);
      await streamableTransport.handleRequest(request, response);
      return;
    }

    if (request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ status: "healthy", service: "open-overleaf-mcp" }));
      return;
    }
  }

  response.writeHead(404, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error: "Endpoint not found" }));
}

function startBackgroundRemoteSync(): void {
  const intervalMs = parseInt(process.env.GIT_SYNC_INTERVAL_MS || "30000", 10);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;

  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const res = await syncFromRemote();
      if (res.changed) {
        console.log(`[MCP Git AutoSync] ${res.message}`);
      }
    } catch {
      // Background sync failures are non-fatal
    } finally {
      running = false;
    }
  }, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
}

/**
 * Main application entrypoint — ensures the repo is cloned before starting Stdio or HTTP transports.
 */
async function startServer(): Promise<void> {
  await ensureRepoCloned();

  if (process.argv.includes("--stdio")) {
    const stdioServerInstance = createMCPServer();
    const stdioTransport = new StdioServerTransport();
    await stdioServerInstance.connect(stdioTransport);
    return;
  }

  startBackgroundRemoteSync();

  const httpServerInstance = http.createServer((request, response) => {
    handleHttpRequest(request, response);
  });

  httpServerInstance.listen(MCP_PORT, () => {
    console.log(`Open-Overleaf MCP Server running on HTTP port ${MCP_PORT}`);
  });
}

const currentFilePath = fileURLToPath(import.meta.url);
const executionArgument = process.argv[1] ? path.resolve(process.argv[1]) : "";
const isDirectExecution =
  executionArgument === currentFilePath ||
  executionArgument.endsWith("mcp-server.ts") ||
  executionArgument.endsWith("mcp-server.js");

if (isDirectExecution) {
  startServer().catch((fatalError) => {
    console.error("Fatal MCP Server error:", fatalError);
    process.exit(1);
  });
}
