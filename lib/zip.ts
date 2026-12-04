import * as fs from "fs";
import * as path from "path";
import * as zlib from "zlib";

export interface ZipEntryInput {
  path: string;
  data: Buffer;
  mtime?: Date;
}

export interface ExtractedZipEntry {
  path: string;
  data: Buffer;
  isDirectory: boolean;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  const builtin = (zlib as any).crc32;
  if (typeof builtin === "function") {
    return builtin(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { time: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const time = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { time, dosDate };
}

/**
 * Creates a standard PKZIP archive buffer using Node's built-in zlib DEFLATE compression.
 */
export function createZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleanName) continue;
    const nameBuf = Buffer.from(cleanName, "utf-8");
    const rawData = entry.data;
    const crc = computeCrc32(rawData);
    const compressed = zlib.deflateRawSync(rawData, { level: 6 });
    const useDeflate = compressed.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : rawData;
    const { time, dosDate } = toDosTimeDate(entry.mtime || new Date());

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += 30 + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Extracts entries from a PKZIP buffer using Central Directory headers (supports STORED and DEFLATE).
 */
export function extractZipBuffer(
  zipBuffer: Buffer,
  options?: { maxEntries?: number; maxTotalBytes?: number }
): ExtractedZipEntry[] {
  const maxEntries = options?.maxEntries ?? 2000;
  const maxTotalBytes = options?.maxTotalBytes ?? 100 * 1024 * 1024;

  // Locate End of Central Directory (EOCD) scanning backwards up to 64KB + 22 bytes
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: End of Central Directory record not found");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > maxEntries) {
    throw new Error(`ZIP archive contains too many entries (${totalEntries} > ${maxEntries})`);
  }
  if (centralOffset + centralSize > zipBuffer.length) {
    throw new Error("Invalid ZIP archive: Central directory out of bounds");
  }

  const results: ExtractedZipEntry[] = [];
  let cursor = centralOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Invalid ZIP archive: corrupt Central Directory entry");
    }

    const method = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

    const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf-8");
    cursor += 46 + nameLen + extraLen + commentLen;

    const isDirectory = rawName.endsWith("/");
    if (isDirectory) {
      results.push({ path: rawName, data: Buffer.alloc(0), isDirectory: true });
      continue;
    }

    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: corrupt local header for ${rawName}`);
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > zipBuffer.length) {
      throw new Error(`Invalid ZIP archive: truncated entry ${rawName}`);
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new Error(`ZIP extracted size exceeds limit (${maxTotalBytes} bytes)`);
    }

    const slice = zipBuffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(slice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(slice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${rawName}`);
    }

    results.push({ path: rawName, data, isDirectory: false });
  }

  return results;
}

const SKIP_EXPORT_ARTIFACTS = new Set([
  ".aux", ".toc", ".lof", ".lot", ".out", ".log", ".fls", ".fdb_latexmk",
  ".bcf", ".run.xml", ".bbl", ".blg", ".xdv", ".nav", ".snm", ".vrb",
]);

/**
 * Builds a ZIP buffer for a project directory (or subset of paths), optionally including compiled PDF.
 */
export function buildProjectZipBuffer(params: {
  projectDir: string;
  projectName: string;
  subPath?: string;
  selectedPaths?: string[];
  includePdf?: boolean;
  includeArtifacts?: boolean;
  compiledPdfPath?: string | null;
}): { buffer: Buffer; fileCount: number } {
  const {
    projectDir,
    subPath,
    selectedPaths,
    includePdf = false,
    includeArtifacts = false,
    compiledPdfPath,
  } = params;

  const entries: ZipEntryInput[] = [];
  const addedPaths = new Set<string>();

  const shouldSkip = (name: string, relPath: string): boolean => {
    if (name === ".git" || name === ".next" || name === ".DS_Store" || name === "__MACOSX") return true;
    if (relPath.startsWith(".git/") || relPath.includes("/.git/")) return true;
    if (!includeArtifacts) {
      const lower = name.toLowerCase();
      if (lower.endsWith(".synctex.gz") || SKIP_EXPORT_ARTIFACTS.has(path.extname(lower))) {
        return true;
      }
    }
    return false;
  };

  const collectPath = (absTarget: string, relBase: string) => {
    if (!fs.existsSync(absTarget)) return;
    const stat = fs.statSync(absTarget);
    const baseName = path.basename(absTarget);
    if (shouldSkip(baseName, relBase)) return;

    if (stat.isDirectory()) {
      for (const dirent of fs.readdirSync(absTarget, { withFileTypes: true })) {
        const childRel = relBase ? `${relBase}/${dirent.name}` : dirent.name;
        collectPath(path.join(absTarget, dirent.name), childRel);
      }
    } else if (stat.isFile()) {
      if (addedPaths.has(relBase)) return;
      addedPaths.add(relBase);
      entries.push({
        path: relBase,
        data: fs.readFileSync(absTarget),
        mtime: stat.mtime,
      });
    }
  };

  const resolvedRoot = path.resolve(projectDir);
  if (selectedPaths && selectedPaths.length > 0) {
    for (const rel of selectedPaths) {
      const cleanRel = rel.replace(/\\/g, "/").replace(/^\/+/, "");
      const abs = path.resolve(resolvedRoot, cleanRel);
      if (abs !== resolvedRoot && !abs.startsWith(resolvedRoot + path.sep)) continue;
      collectPath(abs, cleanRel);
    }
  } else if (subPath) {
    const cleanSub = subPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const abs = path.resolve(resolvedRoot, cleanSub);
    if (abs === resolvedRoot || abs.startsWith(resolvedRoot + path.sep)) {
      collectPath(abs, cleanSub);
    }
  } else {
    collectPath(resolvedRoot, "");
  }

  if (includePdf && compiledPdfPath && fs.existsSync(compiledPdfPath)) {
    const pdfName = path.basename(compiledPdfPath);
    if (!addedPaths.has(pdfName)) {
      const stat = fs.statSync(compiledPdfPath);
      entries.push({
        path: pdfName,
        data: fs.readFileSync(compiledPdfPath),
        mtime: stat.mtime,
      });
    }
  }

  return {
    buffer: createZipBuffer(entries),
    fileCount: entries.length,
  };
}

/**
 * Filters, normalizes, and optionally strips a shared wrapping root folder from extracted ZIP entries.
 */
export function normalizeExtractedZipEntries(
  rawEntries: ExtractedZipEntry[],
  options?: { stripSingleRoot?: boolean }
): Array<{ path: string; data: Buffer }> {
  const stripSingleRoot = options?.stripSingleRoot ?? true;
  const filtered = rawEntries.filter((entry) => {
    if (entry.isDirectory) return false;
    const norm = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!norm) return false;
    if (norm.startsWith("__MACOSX/") || norm.includes("/__MACOSX/")) return false;
    if (norm.startsWith(".git/") || norm.includes("/.git/")) return false;
    if (path.basename(norm) === ".DS_Store") return false;
    const segments = norm.split("/");
    if (segments.some((seg) => seg === ".." || seg === "")) return false;
    return true;
  });

  if (filtered.length === 0) return [];

  let prefixToStrip = "";
  if (stripSingleRoot) {
    const firstSegments = new Set(
      filtered.map((e) => {
        const parts = e.path.replace(/\\/g, "/").replace(/^\/+/, "").split("/");
        return parts.length > 1 ? parts[0] : "";
      })
    );
    const onlyOneRoot = firstSegments.size === 1 && !firstSegments.has("");
    if (onlyOneRoot) {
      const [rootFolder] = Array.from(firstSegments);
      prefixToStrip = `${rootFolder}/`;
    }
  }

  return filtered.map((entry) => {
    const norm = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
    const finalPath = prefixToStrip && norm.startsWith(prefixToStrip)
      ? norm.slice(prefixToStrip.length)
      : norm;
    return { path: finalPath, data: entry.data };
  }).filter((e) => Boolean(e.path));
}
