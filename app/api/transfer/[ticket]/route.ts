import { NextRequest, NextResponse } from "next/server";
import { verifyTransferTicket } from "@/lib/transfer-token";
import { commitPullAndPush, getRepoRoot, resolveSafeProjectPath, writeLocalFileBuffer } from "@/lib/git";
import { readProjectSettings } from "@/lib/project-settings";
import { buildProjectZipBuffer, extractZipBuffer, normalizeExtractedZipEntries } from "@/lib/zip";
import { isCompiledPdfStale } from "@/lib/pdf-cache";
import { findBinaryPath } from "@/lib/latex-engine";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execFileAsync = promisify(execFile);

/**
 * Out-of-band binary transfer endpoint authenticated by short-lived HMAC transfer tickets.
 * Supports GET (export-zip, download-pdf, preview) and POST/PUT (upload, import-zip).
 */
export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ ticket: string }> }
) {
  const { ticket } = await ctx.params;
  const payload = verifyTransferTicket(ticket);
  if (!payload) {
    return NextResponse.json({ ok: false, error: "Invalid or expired transfer ticket" }, { status: 401 });
  }

  try {
    const projectDir = resolveSafeProjectPath(payload.project, "");
    const settings = readProjectSettings(payload.project, getRepoRoot());
    const mainFile = payload.mainFile || settings?.mainFile || "main.tex";

    if (payload.action === "export-zip") {
      if (!fs.existsSync(projectDir)) {
        return NextResponse.json({ ok: false, error: "Project not found" }, { status: 404 });
      }
      const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
      const pdfCand = path.join("/tmp/oo-compile", payload.project, pdfName);
      const { buffer } = buildProjectZipBuffer({
        projectDir,
        projectName: payload.project,
        subPath: payload.targetPath,
        includePdf: Boolean(payload.includePdf),
        compiledPdfPath: fs.existsSync(pdfCand) ? pdfCand : null,
      });
      const safeName = `${payload.project}.zip`.replace(/[^a-zA-Z0-9._\-]/g, "_");
      return new NextResponse(new Uint8Array(buffer), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Length": String(buffer.length),
          "Content-Disposition": `attachment; filename="${safeName}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (payload.action === "download-pdf" || payload.action === "preview") {
      const pdfName = path.basename(mainFile).replace(/\.tex$/i, ".pdf");
      const pdfPath = path.join("/tmp/oo-compile", payload.project, pdfName);
      if (isCompiledPdfStale(projectDir, pdfPath).stale) {
        return NextResponse.json(
          { ok: false, error: "PDF is missing or stale; call compile_project first." },
          { status: 409 }
        );
      }

      if (payload.action === "download-pdf") {
        const pdfBytes = fs.readFileSync(pdfPath);
        return new NextResponse(new Uint8Array(pdfBytes), {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Length": String(pdfBytes.length),
            "Content-Disposition": `attachment; filename="${pdfName}"`,
            "Cache-Control": "no-store",
          },
        });
      }

      const page = payload.page || 1;
      const dpi = payload.dpi || 150;
      const pdftoppmBin = (await findBinaryPath("pdftoppm")) || "pdftoppm";
      const outDir = path.join("/tmp/oo-preview", payload.project, `t_${Date.now()}`);
      fs.mkdirSync(outDir, { recursive: true });
      try {
        await execFileAsync(pdftoppmBin, [
          "-png",
          "-r",
          String(dpi),
          "-f",
          String(page),
          "-l",
          String(page),
          pdfPath,
          path.join(outDir, "p"),
        ]);
        const rendered = fs.readdirSync(outDir).filter((f) => f.startsWith("p-"));
        if (!rendered.length) {
          return NextResponse.json({ ok: false, error: `Page ${page} not rendered` }, { status: 404 });
        }
        const pngBuf = fs.readFileSync(path.join(outDir, rendered[0]));
        return new NextResponse(new Uint8Array(pngBuf), {
          headers: {
            "Content-Type": "image/png",
            "Content-Length": String(pngBuf.length),
            "Cache-Control": "no-store",
          },
        });
      } finally {
        try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
      }
    }

    return NextResponse.json({ ok: false, error: "Ticket action does not support GET" }, { status: 405 });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

async function handleUploadTicket(
  req: NextRequest,
  ctx: { params: Promise<{ ticket: string }> }
) {
  const { ticket } = await ctx.params;
  const payload = verifyTransferTicket(ticket);
  if (!payload) {
    return NextResponse.json({ ok: false, error: "Invalid or expired transfer ticket" }, { status: 401 });
  }

  if (payload.action !== "upload" && payload.action !== "import-zip") {
    return NextResponse.json({ ok: false, error: "Ticket action does not support upload" }, { status: 405 });
  }

  try {
    const contentType = req.headers.get("content-type") || "";
    let incomingBuffer: Buffer;
    let fileNameFromForm = "";

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = (form.get("file") || form.get("files")) as File | null;
      if (!file) {
        return NextResponse.json({ ok: false, error: "Missing 'file' field in multipart upload" }, { status: 400 });
      }
      fileNameFromForm = file.name || "";
      incomingBuffer = Buffer.from(await file.arrayBuffer());
    } else {
      incomingBuffer = Buffer.from(await req.arrayBuffer());
    }

    if (incomingBuffer.length === 0) {
      return NextResponse.json({ ok: false, error: "Empty upload body" }, { status: 400 });
    }

    if (payload.action === "import-zip") {
      const rawEntries = extractZipBuffer(incomingBuffer);
      const normalized = normalizeExtractedZipEntries(rawEntries, { stripSingleRoot: true });
      const targetSubDir = (payload.targetPath || "").replace(/^\/+|\/+$/g, "");
      const written: string[] = [];

      await commitPullAndPush(`feat: ticket import ${normalized.length} file(s) into ${payload.project}`, () => {
        for (const entry of normalized) {
          const relPath = targetSubDir ? `${targetSubDir}/${entry.path}` : entry.path;
          const abs = resolveSafeProjectPath(payload.project, relPath);
          writeLocalFileBuffer(abs, entry.data);
          const compilePath = path.join("/tmp/oo-compile", payload.project, relPath);
          try {
            fs.mkdirSync(path.dirname(compilePath), { recursive: true });
            fs.writeFileSync(compilePath, entry.data);
          } catch {}
          written.push(relPath);
        }
      });

      return NextResponse.json({ ok: true, importedCount: written.length, files: written });
    }

    const relTarget = payload.targetPath || fileNameFromForm;
    if (!relTarget) {
      return NextResponse.json({ ok: false, error: "Target path missing" }, { status: 400 });
    }
    const absTarget = resolveSafeProjectPath(payload.project, relTarget);

    await commitPullAndPush(`feat: upload asset ${relTarget} in ${payload.project}`, () => {
      writeLocalFileBuffer(absTarget, incomingBuffer);
      const compilePath = path.join("/tmp/oo-compile", payload.project, relTarget);
      try {
        fs.mkdirSync(path.dirname(compilePath), { recursive: true });
        fs.writeFileSync(compilePath, incomingBuffer);
      } catch {}
    });

    return NextResponse.json({
      ok: true,
      project: payload.project,
      targetPath: relTarget,
      sizeBytes: incomingBuffer.length,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ ticket: string }> }) {
  return handleUploadTicket(req, ctx);
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ ticket: string }> }) {
  return handleUploadTicket(req, ctx);
}
