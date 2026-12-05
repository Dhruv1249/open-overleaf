import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { requireSession } from "@/lib/session";
import { commitPullAndPush, resolveSafeProjectPath } from "@/lib/git";
import { appendBibtexIfMissing, fetchBibtexEntry } from "@/lib/bibtex-helper";

/**
 * POST /api/projects/[name]/bibtex
 * Resolves a DOI or arXiv ID to BibTeX and optionally appends it to references.bib.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> }
) {
  try {
    const authResult = requireSession(req as unknown as Request);
    if ("error" in authResult) return authResult.error;

    const { name: project } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    const identifier = typeof body.identifier === "string" ? body.identifier.trim() : "";
    const bibFile = typeof body.bibFile === "string" && body.bibFile.trim()
      ? body.bibFile.trim().replace(/^\/+/, "")
      : "references.bib";
    const append = body.append !== false;

    if (!identifier) {
      return NextResponse.json({ ok: false, error: "DOI or arXiv identifier is required" }, { status: 400 });
    }

    const entry = await fetchBibtexEntry(identifier);
    const bibAbsPath = resolveSafeProjectPath(project, bibFile);

    let added = false;
    if (append) {
      const existing = fs.existsSync(bibAbsPath) ? fs.readFileSync(bibAbsPath, "utf-8") : "";
      const merged = appendBibtexIfMissing(existing, entry.bibtex, entry.citationKey);
      added = merged.added;
      if (merged.added) {
        await commitPullAndPush(`feat: add citation ${entry.citationKey} to ${bibFile} in ${project}`, () => {
          fs.mkdirSync(path.dirname(bibAbsPath), { recursive: true });
          fs.writeFileSync(bibAbsPath, merged.content, "utf-8");
        });
      }
    }

    return NextResponse.json({
      ok: true,
      ...entry,
      bibFile,
      added,
      citeCommand: `\\cite{${entry.citationKey}}`,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message || String(err) }, { status: 400 });
  }
}
