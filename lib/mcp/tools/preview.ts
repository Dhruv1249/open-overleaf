import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { execFileAsync, getProjectsDir, resolveSafePath } from "../git.ts";
import { buildInternalHeaders, getPDFPageCount } from "./compile.ts";
import { findBinaryPath } from "../../latex-engine.ts";
import { isCompiledPdfStale } from "../../pdf-cache.ts";
import { createTransferTicket } from "../../transfer-token.ts";
import type { ToolDefinition } from "../types.ts";

function getInternalAppUrl(): string {
  return process.env.INTERNAL_APP_URL || `http://127.0.0.1:${process.env.PORT || "8080"}`;
}

function resolveCompiledPdfOnDisk(projectName: string, pdfFilename: string): string | null {
  const basePdf = path.basename(pdfFilename);
  const candidates = [
    path.join("/tmp/oo-compile", projectName, basePdf),
    path.join("/tmp/oo-compile", projectName, pdfFilename),
    resolveSafePath(projectName, pdfFilename),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

async function ensureFreshCompiledPdf(params: {
  projectName: string;
  pdfFilename: string;
  allowStale?: boolean;
}): Promise<{ pdfPath: string; compileResult: any | null; wasRecompiled: boolean }> {
  const { projectName, pdfFilename, allowStale = false } = params;
  const texName = pdfFilename.replace(/\.pdf$/i, ".tex");
  const projectDir = resolveSafePath(projectName, ".");
  const expectedPdfPath = path.join("/tmp/oo-compile", projectName, path.basename(pdfFilename));

  const currentExisting = resolveCompiledPdfOnDisk(projectName, pdfFilename);
  const staleCheck = currentExisting
    ? isCompiledPdfStale(projectDir, currentExisting)
    : { stale: true, reason: "Compiled PDF not found" };

  let compileResult: any = null;
  let wasRecompiled = false;

  if (!currentExisting || (!allowStale && staleCheck.stale)) {
    const resp = await fetch(
      `${getInternalAppUrl()}/api/projects/${encodeURIComponent(projectName)}/compile`,
      {
        method: "POST",
        headers: buildInternalHeaders(),
        body: JSON.stringify({ mainFile: texName }),
      }
    );
    compileResult = await resp.json().catch(() => ({}));
    if (!resp.ok && !fs.existsSync(expectedPdfPath)) {
      throw new Error(`Failed to compile ${texName} in project ${projectName}: ${compileResult?.error || compileResult?.log || resp.status}`);
    }
    wasRecompiled = true;
  }

  const finalPath = resolveCompiledPdfOnDisk(projectName, pdfFilename);
  if (!finalPath || !fs.existsSync(finalPath)) {
    throw new Error(`PDF ${pdfFilename} not found for project ${projectName}. Compilation may have failed.`);
  }

  return { pdfPath: finalPath, compileResult, wasRecompiled };
}

export const previewToolDefinitions: ToolDefinition[] = [
  {
    name: "get_project_pdf",
    description: "Ensures the project PDF is up-to-date (auto-recompiling if source files changed) and retrieves it as base64 data or metadata.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        pdfName: { type: "string", description: "Target PDF filename (e.g. main.pdf)" },
        allowStale: { type: "boolean", description: "Skip mtime staleness check and serve cached PDF if present (default: false)" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "export_project_pdf",
    description: "Ensures the compiled PDF is fresh (recompiling if stale) and exports/copies it to a local path on the MCP host OR generates a signed HTTP download URL for remote agents.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        destinationPath: { type: "string", description: "Optional local filesystem destination path on the MCP host" },
        pdfName: { type: "string", description: "Target PDF file name (default: main.pdf)" },
        allowStale: { type: "boolean", description: "Skip staleness recompile check (default: false)" },
        publicBaseUrl: { type: "string", description: "Optional external base URL of Open-Overleaf to build a signed downloadUrl" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "get_project_preview_image",
    description: "Renders a page of the compiled PDF (auto-recompiling if source files are newer than the PDF) and returns a native MCP ImageContent preview plus optional file path / crop.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        pageNumber: { type: "number", description: "Page number to render (default: 1)" },
        dpi: { type: "number", description: "Resolution DPI for rasterization (default: 150)" },
        format: { type: "string", enum: ["png", "jpeg"], description: "Image format (default: png)" },
        pdfName: { type: "string", description: "PDF filename (default: main.pdf)" },
        saveToFile: { type: "boolean", description: "Save the image to disk on the MCP host (default: true)" },
        outputPath: { type: "string", description: "Optional specific destination file path on the MCP host" },
        returnImageContent: { type: "boolean", description: "Return native MCP ImageContent so remote multimodal clients see the page directly (default: true)" },
        returnBase64: { type: "boolean", description: "Also include raw base64 string inside the JSON text payload (default: false)" },
        allowStale: { type: "boolean", description: "Skip staleness check (default: false)" },
        crop: {
          type: "object",
          description: "Optional bounding box crop (either ratios 0..1 {top,bottom,left,right} or pixel box {x,y,width,height})",
          properties: {
            top: { type: "number", description: "Top crop start ratio (0.0 = top of page)" },
            bottom: { type: "number", description: "Bottom crop end ratio (1.0 = bottom of page)" },
            left: { type: "number", description: "Left crop start ratio (0.0 = left of page)" },
            right: { type: "number", description: "Right crop end ratio (1.0 = right of page)" },
            x: { type: "number", description: "Pixel X offset" },
            y: { type: "number", description: "Pixel Y offset" },
            width: { type: "number", description: "Pixel width" },
            height: { type: "number", description: "Pixel height" },
          },
        },
      },
      required: ["projectName"],
    },
  },
  {
    name: "sync_to_drive",
    description: "Ensures the project PDF is freshly compiled and syncs it directly to connected Google Drive storage.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        mainFile: { type: "string", description: "Entry .tex file (default: main.tex)" },
      },
      required: ["projectName"],
    },
  },
];

export async function handlePreviewTool(name: string, args: Record<string, any>): Promise<any> {
  if (name === "get_project_pdf") {
    const projectName = String(args?.projectName);
    const pdfFilename = String(args?.pdfName || "main.pdf");
    const allowStale = Boolean(args?.allowStale);

    const { pdfPath, compileResult, wasRecompiled } = await ensureFreshCompiledPdf({
      projectName,
      pdfFilename,
      allowStale,
    });

    const pdfBuffer = fs.readFileSync(pdfPath);
    const base64DataString = pdfBuffer.toString("base64");
    const totalPages = await getPDFPageCount(pdfPath);

    return {
      fileName: pdfFilename,
      mimeType: "application/pdf",
      pageCount: totalPages,
      base64Data: base64DataString,
      sizeBytes: pdfBuffer.length,
      sha256: crypto.createHash("sha256").update(pdfBuffer).digest("hex"),
      compilationStatus: wasRecompiled ? (compileResult?.ok ? "compiled" : "failed") : "fresh-cache",
      wasRecompiled,
      errorCount: compileResult?.errors ?? 0,
      warningCount: compileResult?.warnings ?? 0,
      log: compileResult?.log ?? "",
    };
  }

  if (name === "export_project_pdf") {
    const projectName = String(args?.projectName);
    const destinationPath = args?.destinationPath || args?.destinationLocalPath
      ? String(args?.destinationPath || args?.destinationLocalPath)
      : null;
    const pdfFilename = String(args?.pdfName || "main.pdf");
    const allowStale = Boolean(args?.allowStale);

    const { pdfPath, wasRecompiled } = await ensureFreshCompiledPdf({
      projectName,
      pdfFilename,
      allowStale,
    });

    const stats = fs.statSync(pdfPath);
    const totalPages = await getPDFPageCount(pdfPath);
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(pdfPath)).digest("hex");

    const texName = pdfFilename.replace(/\.pdf$/i, ".tex");
    const { ticket, expiresAt } = createTransferTicket({
      project: projectName,
      action: "download-pdf",
      mainFile: texName,
    });
    const baseUrl = (args?.publicBaseUrl ? String(args.publicBaseUrl) : process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    const downloadPath = `/api/transfer/${ticket}`;
    const downloadUrl = baseUrl ? `${baseUrl}${downloadPath}` : downloadPath;

    let resolvedDestination: string | undefined;
    if (destinationPath) {
      resolvedDestination = path.resolve(destinationPath);
      fs.mkdirSync(path.dirname(resolvedDestination), { recursive: true });
      fs.copyFileSync(pdfPath, resolvedDestination);
    }

    return {
      success: true,
      message: resolvedDestination
        ? `Successfully exported PDF to ${resolvedDestination}`
        : `Compiled PDF ready for download at ${downloadUrl}`,
      ...(resolvedDestination ? { exportedPath: resolvedDestination, destinationPath: resolvedDestination } : {}),
      downloadPath,
      downloadUrl,
      expiresAt,
      sizeBytes: stats.size,
      pageCount: totalPages,
      sha256,
      wasRecompiled,
    };
  }

  if (name === "get_project_preview_image") {
    const projectName = String(args?.projectName);
    const pdfFilename = String(args?.pdfName || "main.pdf");
    const targetPageNumber = Math.max(1, parseInt(String(args?.pageNumber || "1"), 10) || 1);
    const resolutionDPI = Math.min(300, Math.max(72, parseInt(String(args?.dpi || "150"), 10) || 150));
    const format = args?.format === "jpeg" ? "jpeg" : "png";
    const saveToFile = typeof args?.saveToFile === "boolean" ? args.saveToFile : true;
    const returnImageContent = args?.returnImageContent !== false;
    const returnBase64 = Boolean(args?.returnBase64);
    const allowStale = Boolean(args?.allowStale);
    const customOutputPath = args?.outputPath
      ? String(args.outputPath)
      : typeof args?.saveToFile === "string"
        ? String(args.saveToFile)
        : null;
    const crop = args?.crop;

    const { pdfPath, compileResult, wasRecompiled } = await ensureFreshCompiledPdf({
      projectName,
      pdfFilename,
      allowStale,
    });

    const previewDir = path.join("/tmp/oo-preview", projectName);
    fs.mkdirSync(previewDir, { recursive: true });

    // Use unique run prefix so stale page images are never matched
    const runPrefix = path.join(previewDir, `p${targetPageNumber}_${Date.now()}`);
    const pdftoppmBin = (await findBinaryPath("pdftoppm")) || "pdftoppm";

    await execFileAsync(pdftoppmBin, [
      format === "jpeg" ? "-jpeg" : "-png",
      "-r", String(resolutionDPI),
      "-f", String(targetPageNumber),
      "-l", String(targetPageNumber),
      pdfPath,
      runPrefix,
    ]);

    const prefixBase = path.basename(runPrefix);
    const ext = format === "jpeg" ? ".jpg" : ".png";
    const matchedFiles = fs.readdirSync(previewDir)
      .filter((f) => f.startsWith(`${prefixBase}-`) && f.endsWith(ext));

    if (matchedFiles.length === 0) {
      throw new Error(`Failed generating ${format.toUpperCase()} preview image for page ${targetPageNumber}`);
    }

    let currentImgPath = path.join(previewDir, matchedFiles[0]);

    if (crop && typeof crop === "object") {
      try {
        const convertBin = (await findBinaryPath("convert")) || "convert";
        let cropX = 0;
        let cropY = 0;
        let cropW = 0;
        let cropH = 0;

        if (typeof crop.width === "number" && typeof crop.height === "number") {
          cropX = Math.max(0, Math.floor(crop.x ?? 0));
          cropY = Math.max(0, Math.floor(crop.y ?? 0));
          cropW = Math.max(1, Math.floor(crop.width));
          cropH = Math.max(1, Math.floor(crop.height));
        } else {
          const identifyBin = (await findBinaryPath("identify")) || "identify";
          const { stdout: dimsOut } = await execFileAsync(identifyBin, ["-format", "%w %h", currentImgPath]);
          const [fullW, fullH] = dimsOut.trim().split(" ").map((v) => parseInt(v, 10));

          const topRatio = Math.max(0, Math.min(Number(crop.top ?? 0), 1));
          const bottomRatio = Math.max(topRatio, Math.min(Number(crop.bottom ?? 1), 1));
          const leftRatio = Math.max(0, Math.min(Number(crop.left ?? 0), 1));
          const rightRatio = Math.max(leftRatio, Math.min(Number(crop.right ?? 1), 1));

          cropX = Math.floor(leftRatio * fullW);
          cropY = Math.floor(topRatio * fullH);
          cropW = Math.max(1, Math.floor((rightRatio - leftRatio) * fullW));
          cropH = Math.max(1, Math.floor((bottomRatio - topRatio) * fullH));
        }

        const croppedPath = path.join(previewDir, `cropped_p${targetPageNumber}_${Date.now()}${ext}`);
        await execFileAsync(convertBin, [
          currentImgPath,
          "-crop", `${cropW}x${cropH}+${cropX}+${cropY}`,
          "+repage",
          croppedPath,
        ]);

        if (fs.existsSync(croppedPath)) {
          try { fs.unlinkSync(currentImgPath); } catch {}
          currentImgPath = croppedPath;
        }
      } catch (cropErr: any) {
        console.warn(`[preview] ImageMagick crop failed, using uncropped image:`, cropErr.message);
      }
    }

    let finalDestination = currentImgPath;
    if (customOutputPath) {
      finalDestination = path.resolve(customOutputPath);
      fs.mkdirSync(path.dirname(finalDestination), { recursive: true });
      fs.copyFileSync(currentImgPath, finalDestination);
      try { fs.unlinkSync(currentImgPath); } catch {}
    }

    const imageBuffer = fs.readFileSync(finalDestination);
    const mimeType = format === "jpeg" ? "image/jpeg" : "image/png";
    const base64String = (returnBase64 || returnImageContent || !saveToFile)
      ? imageBuffer.toString("base64")
      : undefined;

    if (!saveToFile && !customOutputPath) {
      try { fs.unlinkSync(finalDestination); } catch {}
    }

    const summaryPayload = {
      fileName: `${path.basename(pdfFilename, ".pdf")}_p${targetPageNumber}${ext}`,
      mimeType,
      pageNumber: targetPageNumber,
      previewPath: saveToFile || customOutputPath ? finalDestination : undefined,
      sizeBytes: imageBuffer.length,
      ...(returnBase64 && base64String ? { base64Data: base64String } : {}),
      compilationStatus: wasRecompiled ? (compileResult?.ok ? "compiled" : "failed") : "fresh-cache",
      wasRecompiled,
      message: `Page ${targetPageNumber} rendered${crop ? " (cropped)" : ""} successfully`,
    };

    if (returnImageContent && base64String) {
      return {
        ...summaryPayload,
        _mcpContent: [
          { type: "text", text: JSON.stringify(summaryPayload) },
          { type: "image", data: base64String, mimeType },
        ],
      };
    }

    return summaryPayload;
  }

  if (name === "sync_to_drive") {
    const projectName = String(args?.projectName);
    const mainFile = String(args?.mainFile || "main.tex");

    await ensureFreshCompiledPdf({
      projectName,
      pdfFilename: mainFile.replace(/\.tex$/i, ".pdf"),
      allowStale: false,
    });

    const response = await fetch(`${getInternalAppUrl()}/api/drive/sync`, {
      method: "POST",
      headers: buildInternalHeaders(),
      body: JSON.stringify({ project: projectName, mainFile }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.error) {
      throw new Error(`Drive sync failed: ${data?.error || response.status}`);
    }
    return {
      driveUrl: data.webViewLink,
      fileId: data.fileId,
      drivePath: data.drivePath,
      projectsDir: getProjectsDir(),
    };
  }

  throw new Error(`Unknown preview tool: ${name}`);
}
