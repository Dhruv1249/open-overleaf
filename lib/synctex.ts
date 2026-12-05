import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { findBinaryPath } from "./latex-engine.ts";

const execFileAsync = promisify(execFile);

export interface SynctexForwardResult {
  ok: boolean;
  page?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  error?: string;
}

export interface SynctexInverseResult {
  ok: boolean;
  file?: string;
  line?: number;
  column?: number;
  error?: string;
}

/**
 * Parses `synctex view` stdout into PDF page & bounding-box coordinates (points, origin top-left).
 */
export function parseSynctexViewOutput(stdout: string): SynctexForwardResult {
  const pageMatch = stdout.match(/^Page:(\d+)/m);
  const xMatch = stdout.match(/^x:([0-9.-]+)/m);
  const yMatch = stdout.match(/^y:([0-9.-]+)/m);
  const wMatch = stdout.match(/^W:([0-9.-]+)/m);
  const hMatch = stdout.match(/^H:([0-9.-]+)/m);

  if (!pageMatch) {
    return { ok: false, error: "No SyncTeX forward match found for that line" };
  }

  return {
    ok: true,
    page: parseInt(pageMatch[1], 10),
    x: xMatch ? parseFloat(xMatch[1]) : 0,
    y: yMatch ? parseFloat(yMatch[1]) : 0,
    w: wMatch ? parseFloat(wMatch[1]) : 100,
    h: hMatch ? parseFloat(hMatch[1]) : 14,
  };
}

/**
 * Parses `synctex edit` stdout into source file path, line, and column.
 */
export function parseSynctexEditOutput(stdout: string, workDir: string): SynctexInverseResult {
  const inputMatch = stdout.match(/^Input:(.+)$/m);
  const lineMatch = stdout.match(/^Line:(\d+)/m);
  const colMatch = stdout.match(/^Column:(-?\d+)/m);

  if (!inputMatch || !lineMatch) {
    return { ok: false, error: "No SyncTeX inverse match found at that PDF position" };
  }

  let file = inputMatch[1].trim();
  const normalizedWorkDir = path.resolve(workDir) + path.sep;
  if (file.startsWith(normalizedWorkDir)) {
    file = file.slice(normalizedWorkDir.length);
  }
  file = file.replace(/^\.\//, "");

  return {
    ok: true,
    file,
    line: Math.max(1, parseInt(lineMatch[1], 10)),
    column: colMatch ? Math.max(1, parseInt(colMatch[1], 10)) : 1,
  };
}

/**
 * Runs `synctex view` (source line -> PDF page/coordinates).
 */
export async function runSynctexForward(params: {
  workDir: string;
  pdfPath: string;
  texFile: string;
  line: number;
  column?: number;
}): Promise<SynctexForwardResult> {
  const { workDir, pdfPath, texFile, line, column = 1 } = params;
  const synctexBin = await findBinaryPath("synctex");
  if (!synctexBin) {
    return { ok: false, error: "synctex binary not installed" };
  }
  if (!fs.existsSync(pdfPath)) {
    return { ok: false, error: "Compiled PDF not found" };
  }

  const absTex = path.resolve(workDir, texFile);
  try {
    const { stdout } = await execFileAsync(
      synctexBin,
      ["view", "-i", `${line}:${column}:${absTex}`, "-o", pdfPath],
      { cwd: workDir, timeout: 10000 }
    );
    return parseSynctexViewOutput(stdout);
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}

/**
 * Runs `synctex edit` (PDF page & point coordinates -> source file/line).
 */
export async function runSynctexInverse(params: {
  workDir: string;
  pdfPath: string;
  page: number;
  x: number;
  y: number;
}): Promise<SynctexInverseResult> {
  const { workDir, pdfPath, page, x, y } = params;
  const synctexBin = await findBinaryPath("synctex");
  if (!synctexBin) {
    return { ok: false, error: "synctex binary not installed" };
  }
  if (!fs.existsSync(pdfPath)) {
    return { ok: false, error: "Compiled PDF not found" };
  }

  try {
    const { stdout } = await execFileAsync(
      synctexBin,
      ["edit", "-o", `${page}:${x}:${y}:${pdfPath}`],
      { cwd: workDir, timeout: 10000 }
    );
    return parseSynctexEditOutput(stdout, workDir);
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}
