import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";
import { NextRequest } from "next/server.js";

import {
  createZipBuffer,
  extractZipBuffer,
  normalizeExtractedZipEntries,
  buildProjectZipBuffer,
} from "../lib/zip.ts";
import { createTransferTicket, verifyTransferTicket } from "../lib/transfer-token.ts";
import {
  resolveCompileEngine,
  detectMainTexFile,
  syncProjectDirIncremental,
} from "../lib/latex-engine.ts";
import { parseLatexDiagnostics, filterCompilationLog } from "../lib/latex-diagnostics.ts";
import { isCompiledPdfStale } from "../lib/pdf-cache.ts";
import { readProjectSettings, writeProjectSettings } from "../lib/project-settings.ts";
import { getEffectiveMCPToken } from "../lib/mcp-auth.ts";
import { middleware } from "../middleware.ts";
import { resolveSafePath, syncFromRemote } from "../lib/mcp/git.ts";
import { handleHttpRequest } from "../mcp-server.ts";

describe("ZIP Archive Utilities", () => {
  test("creates and extracts DEFLATE and STORED ZIP archives with UTF-8 paths", () => {
    const zipBuf = createZipBuffer([
      { path: "paper/main.tex", data: Buffer.from("\\documentclass{article}\\begin{document}Hello\\end{document}") },
      { path: "paper/tiny.txt", data: Buffer.from("hi") },
    ]);
    const entries = extractZipBuffer(zipBuf);
    assert.strictEqual(entries.length, 2);
    assert.strictEqual(entries[0].path, "paper/main.tex");
    assert.ok(entries[0].data.toString("utf-8").includes("Hello"));
    assert.strictEqual(entries[1].path, "paper/tiny.txt");
    assert.strictEqual(entries[1].data.toString("utf-8"), "hi");
  });

  test("normalizes ZIP entries: strips single shared root, ignores __MACOSX/.git, blocks Zip-Slip", () => {
    const normalized = normalizeExtractedZipEntries([
      { path: "my-paper/main.tex", data: Buffer.from("main"), isDirectory: false },
      { path: "my-paper/sections/intro.tex", data: Buffer.from("intro"), isDirectory: false },
      { path: "__MACOSX/._main.tex", data: Buffer.from("junk"), isDirectory: false },
      { path: "my-paper/.git/config", data: Buffer.from("git"), isDirectory: false },
      { path: "../../etc/passwd", data: Buffer.from("bad"), isDirectory: false },
    ]);

    assert.deepStrictEqual(
      normalized.map((e) => e.path),
      ["main.tex", "sections/intro.tex"]
    );
  });

  test("buildProjectZipBuffer excludes .git and TeX aux artifacts and optionally includes compiled PDF", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo-zip-proj-"));
    try {
      fs.mkdirSync(path.join(tmpDir, ".git"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, ".git", "HEAD"), "ref: refs/heads/main");
      fs.writeFileSync(path.join(tmpDir, "main.tex"), "\\documentclass{article}");
      fs.writeFileSync(path.join(tmpDir, "main.aux"), "aux");
      fs.writeFileSync(path.join(tmpDir, "main.log"), "log");

      const compiledPdf = path.join(tmpDir, "compiled.pdf");
      fs.writeFileSync(compiledPdf, "%PDF-1.4");

      const { buffer } = buildProjectZipBuffer({
        projectDir: tmpDir,
        projectName: "demo",
        includePdf: true,
        compiledPdfPath: compiledPdf,
      });

      const extracted = extractZipBuffer(buffer).map((e) => e.path);
      assert.ok(extracted.includes("main.tex"));
      assert.ok(extracted.includes("compiled.pdf"));
      assert.ok(!extracted.includes("main.aux"));
      assert.ok(!extracted.includes("main.log"));
      assert.ok(!extracted.some((p) => p.includes(".git")));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Transfer Tickets & Edge Middleware Auth", () => {
  test("creates and verifies HMAC transfer tickets and rejects tampering", () => {
    process.env.SESSION_SECRET = "test-transfer-secret-123";
    const { ticket } = createTransferTicket({
      project: "thesis",
      action: "upload",
      targetPath: "images/fig1.png",
    }, 300);

    const verified = verifyTransferTicket(ticket);
    assert.ok(verified);
    assert.strictEqual(verified.project, "thesis");
    assert.strictEqual(verified.action, "upload");
    assert.strictEqual(verified.targetPath, "images/fig1.png");

    const tampered = ticket.slice(0, -2) + "XX";
    assert.strictEqual(verifyTransferTicket(tampered), null);
  });

  test("middleware accepts derived getEffectiveMCPToken() and blocks dotted API paths without auth", async () => {
    const origSecret = process.env.SESSION_SECRET;
    const origMcp = process.env.OVERLEAF_MCP_TOKEN;
    delete process.env.OVERLEAF_MCP_TOKEN;
    process.env.SESSION_SECRET = "derived-token-test-secret";

    try {
      const derivedToken = getEffectiveMCPToken();
      const unauthReq = new NextRequest("http://localhost:3000/api/projects/my.v2.project/compile", {
        method: "POST",
      });
      const unauthResp = await middleware(unauthReq);
      assert.strictEqual(unauthResp.status, 401);

      const authReq = new NextRequest("http://localhost:3000/api/projects/my.v2.project/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${derivedToken}` },
      });
      const authResp = await middleware(authReq);
      assert.strictEqual(authResp.status, 200);
    } finally {
      process.env.SESSION_SECRET = origSecret;
      process.env.OVERLEAF_MCP_TOKEN = origMcp;
    }
  });
});

describe("Engine Resolution, Incremental Sync & Diagnostics", () => {
  test("resolveCompileEngine defaults auto to pdflatex, detects fontspec -> xelatex, luacode -> lualatex, and magic comments", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo-engine-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "plain.tex"), "\\documentclass{IEEEtran}\n\\begin{document}Hi\\end{document}");
      fs.writeFileSync(path.join(tmpDir, "xe.tex"), "\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}Hi\\end{document}");
      fs.writeFileSync(path.join(tmpDir, "lua.tex"), "\\documentclass{article}\n\\usepackage{luacode}\n\\begin{document}Hi\\end{document}");
      fs.writeFileSync(path.join(tmpDir, "magic.tex"), "% !TeX program = xelatex\n\\documentclass{article}\n\\begin{document}Hi\\end{document}");

      const engines: Array<"pdflatex" | "xelatex" | "lualatex"> = ["pdflatex", "xelatex", "lualatex"];

      assert.strictEqual(
        resolveCompileEngine({ requestedEngine: "auto", projectDir: tmpDir, mainFile: "plain.tex", availableEngines: engines }),
        "pdflatex"
      );
      assert.strictEqual(
        resolveCompileEngine({ requestedEngine: "auto", projectDir: tmpDir, mainFile: "xe.tex", availableEngines: engines }),
        "xelatex"
      );
      assert.strictEqual(
        resolveCompileEngine({ requestedEngine: "auto", projectDir: tmpDir, mainFile: "lua.tex", availableEngines: engines }),
        "lualatex"
      );
      assert.strictEqual(
        resolveCompileEngine({ requestedEngine: "auto", projectDir: tmpDir, mainFile: "magic.tex", availableEngines: engines }),
        "xelatex"
      );
      assert.strictEqual(detectMainTexFile(tmpDir), "lua.tex");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("syncProjectDirIncremental preserves unchanged timestamps and build artifacts", async () => {
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "oo-sync-src-"));
    const dst = fs.mkdtempSync(path.join(os.tmpdir(), "oo-sync-dst-"));
    try {
      fs.writeFileSync(path.join(src, "main.tex"), "hello");
      fs.writeFileSync(path.join(src, "old.tex"), "remove-me");
      syncProjectDirIncremental(src, dst);

      const auxPath = path.join(dst, "main.aux");
      fs.writeFileSync(auxPath, "cached-aux");
      const firstMtime = fs.statSync(path.join(dst, "main.tex")).mtimeMs;

      fs.unlinkSync(path.join(src, "old.tex"));
      await new Promise((r) => setTimeout(r, 20));
      syncProjectDirIncremental(src, dst);

      assert.strictEqual(fs.statSync(path.join(dst, "main.tex")).mtimeMs, firstMtime);
      assert.ok(fs.existsSync(auxPath), "Build artifact .aux should be preserved");
      assert.ok(!fs.existsSync(path.join(dst, "old.tex")), "Deleted source file should be pruned");
    } finally {
      fs.rmSync(src, { recursive: true, force: true });
      fs.rmSync(dst, { recursive: true, force: true });
    }
  });

  test("parseLatexDiagnostics tracks TeX file stack, l.<line> errors, and filterCompilationLog filters properly", () => {
    const sampleLog = [
      "(./main.tex",
      "(./sections/intro.tex",
      "LaTeX Warning: Citation `smith2024' on page 1 undefined on input line 14.",
      "Overfull \\hbox (12.3pt too wide) in paragraph at lines 20--22",
      ")",
      "! Undefined control sequence.",
      "l.42 \\badmacro",
      "./main.tex:55: Missing $ inserted.",
      ")",
    ].join("\n");

    const parsed = parseLatexDiagnostics(sampleLog);
    assert.strictEqual(parsed.totalErrors, 2);
    assert.strictEqual(parsed.totalWarnings, 2);
    assert.strictEqual(parsed.errors[0].line, 42);
    assert.strictEqual(parsed.errors[0].file, "main.tex");
    assert.strictEqual(parsed.errors[1].file, "main.tex");
    assert.strictEqual(parsed.errors[1].line, 55);
    assert.strictEqual(parsed.warnings[0].file, "sections/intro.tex");
    assert.strictEqual(parsed.warnings[0].line, 14);
    assert.strictEqual(parsed.warnings[1].file, "sections/intro.tex");
    assert.strictEqual(parsed.warnings[1].line, 20);

    const errLog = filterCompilationLog(sampleLog, { errorsOnly: true });
    assert.ok(errLog.log.includes("Undefined control sequence"));
    assert.ok(!errLog.log.includes("Overfull"));

    const grepLog = filterCompilationLog(sampleLog, { grep: "smith2024" });
    assert.strictEqual(grepLog.returnedLines, 1);
    assert.ok(grepLog.log.includes("smith2024"));
  });

  test("isCompiledPdfStale detects source edits newer than PDF while ignoring build artifacts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo-stale-"));
    try {
      const texPath = path.join(tmpDir, "main.tex");
      const pdfPath = path.join(tmpDir, "main.pdf");
      fs.writeFileSync(texPath, "v1");
      await new Promise((r) => setTimeout(r, 20));
      fs.writeFileSync(pdfPath, "%PDF-1.4");

      assert.strictEqual(isCompiledPdfStale(tmpDir, pdfPath).stale, false);

      await new Promise((r) => setTimeout(r, 20));
      fs.writeFileSync(path.join(tmpDir, "main.log"), "log updated");
      assert.strictEqual(isCompiledPdfStale(tmpDir, pdfPath).stale, false);

      await new Promise((r) => setTimeout(r, 20));
      fs.writeFileSync(texPath, "v2");
      const staleAfterEdit = isCompiledPdfStale(tmpDir, pdfPath);
      assert.strictEqual(staleAfterEdit.stale, true);
      assert.strictEqual(staleAfterEdit.newestSourceFile, "main.tex");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("writeProjectSettings & readProjectSettings unify engine/compiler and extended compile flags", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oo-settings-"));
    try {
      const saved = writeProjectSettings("proj1", {
        engine: "pdflatex",
        mainFile: "paper.tex",
        shellEscape: true,
        haltOnError: true,
        draftMode: false,
      }, tmpRoot);
      assert.strictEqual(saved.engine, "pdflatex");
      assert.strictEqual(saved.compiler, "pdflatex");
      assert.strictEqual(saved.shellEscape, true);

      const loaded = readProjectSettings("proj1", tmpRoot);
      assert.ok(loaded);
      assert.strictEqual(loaded.engine, "pdflatex");
      assert.strictEqual(loaded.mainFile, "paper.tex");
      assert.strictEqual(loaded.haltOnError, true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("MCP Extended Tools, Single-Pass latexmk, Stale Auto-Recompile & Git Remote Sync", () => {
  const testPort = 48293;
  const mockAppPort = 48294;
  const testToken = "unit-test-features-token";
  let mcpServer: http.Server;
  let mockAppServer: http.Server;
  let tmpProjectsRoot: string;
  let bareRemoteDir: string;
  let compileCallCount = 0;

  before(async () => {
    const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "oo-feat-suite-"));
    bareRemoteDir = path.join(baseTmp, "remote.git");
    tmpProjectsRoot = path.join(baseTmp, "projects");

    execSync(`git init --bare -b main "${bareRemoteDir}"`);
    execSync(`git clone "${bareRemoteDir}" "${tmpProjectsRoot}"`);
    execSync("git config user.name 'Tester'", { cwd: tmpProjectsRoot });
    execSync("git config user.email 'tester@example.com'", { cwd: tmpProjectsRoot });

    fs.mkdirSync(path.join(tmpProjectsRoot, "demo"), { recursive: true });
    fs.writeFileSync(path.join(tmpProjectsRoot, "demo", "main.tex"), "\\documentclass{article}\\begin{document}Hello world\\end{document}");
    execSync("git add -A && git commit -m 'init'", { cwd: tmpProjectsRoot });
    execSync("git push -u origin main", { cwd: tmpProjectsRoot });

    process.env.OVERLEAF_MCP_TOKEN = testToken;
    process.env.PROJECTS_DIR = tmpProjectsRoot;
    process.env.INTERNAL_APP_URL = `http://127.0.0.1:${mockAppPort}`;

    mockAppServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url?.endsWith("/compile")) {
        compileCallCount++;
        const compileDir = "/tmp/oo-compile/demo";
        fs.mkdirSync(compileDir, { recursive: true });
        fs.writeFileSync(path.join(compileDir, "main.pdf"), "%PDF-1.4 mock", "utf-8");
        const logText = "This is pdfTeX\nLaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.\n";
        fs.writeFileSync(path.join(compileDir, "compile.log"), logText, "utf-8");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          engine: "pdflatex",
          method: "latexmk",
          durationMs: 120,
          pdfFile: "main.pdf",
          errors: 0,
          warnings: 1,
          log: logText,
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => mockAppServer.listen(mockAppPort, () => r()));

    mcpServer = http.createServer((req, res) => {
      handleHttpRequest(req, res);
    });
    await new Promise<void>((r) => mcpServer.listen(testPort, () => r()));
  });

  after(async () => {
    await new Promise<void>((r) => mcpServer.close(() => r()));
    await new Promise<void>((r) => mockAppServer.close(() => r()));
    try { fs.rmSync(path.dirname(tmpProjectsRoot), { recursive: true, force: true }); } catch {}
    try { fs.rmSync("/tmp/oo-compile/demo", { recursive: true, force: true }); } catch {}
  });

  async function callTool(tool: string, args: Record<string, any>) {
    const resp = await fetch(`http://127.0.0.1:${testPort}/api/mcp/tool`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${testToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ tool, arguments: args }),
    });
    return resp.json();
  }

  test("resolveSafePath rejects sibling prefix directory traversal", () => {
    assert.throws(() => resolveSafePath("../projects-evil", "main.tex"), /Security Violation/);
    assert.throws(() => resolveSafePath("demo", "../other/secret.tex"), /Security Violation/);
  });

  test("compile_project runs only 1 HTTP call when backend uses latexmk (no double multi-pass loop)", async () => {
    compileCallCount = 0;
    const res = await callTool("compile_project", { projectName: "demo", maxRuns: 4 });
    assert.strictEqual(res.success, true);
    assert.strictEqual(compileCallCount, 1);
    assert.strictEqual(res.result.runsCompleted, 1);
    assert.strictEqual(res.result.engine, "pdflatex");
    assert.strictEqual(res.result.method, "latexmk");
  });

  test("get_compilation_log supports warningsOnly and grep filters", async () => {
    const res = await callTool("get_compilation_log", {
      projectName: "demo",
      warningsOnly: true,
      grep: "Label",
    });
    assert.strictEqual(res.success, true);
    assert.ok(res.result.log.includes("Label(s) may have changed"));
  });

  test("export_project_pdf auto-recompiles when source file is newer than cached PDF", async () => {
    const pdfPath = "/tmp/oo-compile/demo/main.pdf";
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.writeFileSync(pdfPath, "%PDF-1.4 old");
    await new Promise((r) => setTimeout(r, 25));
    fs.writeFileSync(path.join(tmpProjectsRoot, "demo", "main.tex"), "\\documentclass{article}\\begin{document}Updated\\end{document}");

    compileCallCount = 0;
    const exportDest = path.join(os.tmpdir(), `exported-demo-${Date.now()}.pdf`);
    try {
      const res = await callTool("export_project_pdf", {
        projectName: "demo",
        destinationPath: exportDest,
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.result.wasRecompiled, true);
      assert.strictEqual(compileCallCount, 1);
      assert.ok(fs.existsSync(exportDest));
    } finally {
      try { fs.unlinkSync(exportDest); } catch {}
    }
  });

  test("create_upload_ticket, export_project_zip, import_project_zip, and get_word_count work end-to-end", async () => {
    const ticketRes = await callTool("create_upload_ticket", {
      projectName: "demo",
      action: "upload",
      targetPath: "images/fig.png",
    });
    assert.strictEqual(ticketRes.success, true);
    assert.ok(ticketRes.result.uploadPath.startsWith("/api/transfer/"));

    const zipRes = await callTool("export_project_zip", {
      projectName: "demo",
      returnBase64: true,
    });
    assert.strictEqual(zipRes.success, true);
    assert.ok(zipRes.result.fileCount >= 1);
    assert.ok(zipRes.result.base64Data);

    const importRes = await callTool("import_project_zip", {
      projectName: "imported-demo",
      createProject: true,
      base64Content: zipRes.result.base64Data,
    });
    assert.strictEqual(importRes.success, true);
    assert.strictEqual(importRes.result.mainFile, "main.tex");
    assert.ok(fs.existsSync(path.join(tmpProjectsRoot, "imported-demo", "main.tex")));

    const wcRes = await callTool("get_word_count", { projectName: "demo", mainFile: "main.tex" });
    assert.strictEqual(wcRes.success, true);
    assert.ok(wcRes.result.totalWords >= 1);
  });

  test("syncFromRemote pulls commits pushed from an external local clone", async () => {
    const externalClone = fs.mkdtempSync(path.join(os.tmpdir(), "oo-ext-clone-"));
    try {
      execSync(`git clone "${bareRemoteDir}" "${externalClone}"`);
      execSync("git config user.name 'External'", { cwd: externalClone });
      execSync("git config user.email 'ext@example.com'", { cwd: externalClone });
      fs.writeFileSync(path.join(externalClone, "demo", "from_laptop.tex"), "\\section{External Edit}");
      execSync("git add -A && git commit -m 'external push' && git push origin main", { cwd: externalClone });

      const syncRes = await syncFromRemote();
      assert.strictEqual(syncRes.ok, true);
      assert.strictEqual(syncRes.changed, true);
      assert.ok(fs.existsSync(path.join(tmpProjectsRoot, "demo", "from_laptop.tex")));
    } finally {
      fs.rmSync(externalClone, { recursive: true, force: true });
    }
  });
});
