import * as crypto from "crypto";
import { getEffectiveMCPToken } from "./mcp-auth.ts";

export type TransferAction =
  | "upload"
  | "import-zip"
  | "export-zip"
  | "download-pdf"
  | "preview"
  | "share-pdf"
  | "share-project";

export interface TransferTicketPayload {
  project: string;
  action: TransferAction;
  targetPath?: string;
  mainFile?: string;
  includePdf?: boolean;
  page?: number;
  dpi?: number;
  exp: number;
}

function getSigningSecret(): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.OVERLEAF_MCP_TOKEN) return process.env.OVERLEAF_MCP_TOKEN;
  if (process.env.OVERLEAF_MCP_SECRET) return process.env.OVERLEAF_MCP_SECRET;
  return getEffectiveMCPToken();
}

/**
 * Signs a short-lived HMAC-SHA256 transfer ticket for out-of-band binary transfers or read-only shares.
 */
export function createTransferTicket(
  payload: Omit<TransferTicketPayload, "exp">,
  ttlSeconds = 600
): { ticket: string; expiresAt: number } {
  const maxTtl = payload.action === "share-pdf" || payload.action === "share-project" ? 30 * 86400 : 3600;
  const exp = Math.floor(Date.now() / 1000) + Math.max(30, Math.min(maxTtl, ttlSeconds));
  const fullPayload: TransferTicketPayload = { ...payload, exp };
  const encoded = Buffer.from(JSON.stringify(fullPayload), "utf-8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");
  return { ticket: `${encoded}.${signature}`, expiresAt: exp * 1000 };
}

/**
 * Verifies a transfer ticket signature and expiration, returning the decoded payload or null.
 */
export function verifyTransferTicket(ticket: string): TransferTicketPayload | null {
  if (!ticket || !ticket.includes(".")) return null;
  const [encoded, signature] = ticket.split(".");
  if (!encoded || !signature) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf-8")) as TransferTicketPayload;
    if (!payload.project || !payload.action || !payload.exp) return null;
    if (Date.now() >= payload.exp * 1000) return null;
    return payload;
  } catch {
    return null;
  }
}
