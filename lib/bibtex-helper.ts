/**
 * Normalizes a DOI or arXiv identifier/URL and fetches a formatted BibTeX entry.
 */
export function normalizeCitationIdentifier(rawInput: string): { kind: "doi" | "arxiv"; id: string; doi: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Identifier cannot be empty");
  }

  // arXiv URL or prefix: https://arxiv.org/abs/2301.00001 or arXiv:2301.00001v2
  const arxivMatch = trimmed.match(/(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z\-]+\/[0-9]{7}(?:v\d+)?)/i)
    || (/^[0-9]{4}\.[0-9]{4,5}(?:v\d+)?$/.test(trimmed) ? [trimmed, trimmed] : null);

  if (arxivMatch) {
    const cleanArxiv = arxivMatch[1].replace(/v\d+$/i, "");
    return {
      kind: "arxiv",
      id: cleanArxiv,
      doi: `10.48550/arXiv.${cleanArxiv}`,
    };
  }

  // DOI URL or raw DOI
  const cleanDoi = trimmed
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();

  if (!/^10\.\d{4,9}\/\S+$/i.test(cleanDoi)) {
    throw new Error(`Unrecognized DOI or arXiv identifier: "${rawInput}"`);
  }

  return {
    kind: "doi",
    id: cleanDoi,
    doi: cleanDoi,
  };
}

/**
 * Fetches BibTeX from doi.org content negotiation (with arXiv Atom XML fallback).
 */
export async function fetchBibtexEntry(rawIdentifier: string): Promise<{
  bibtex: string;
  citationKey: string;
  identifier: string;
  kind: "doi" | "arxiv";
}> {
  const parsed = normalizeCitationIdentifier(rawIdentifier);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const doiUrl = `https://doi.org/${encodeURIComponent(parsed.doi).replace(/%2F/g, "/")}`;
    const resp = await fetch(doiUrl, {
      headers: {
        Accept: "application/x-bibtex; charset=utf-8",
        "User-Agent": "open-overleaf/1.0",
      },
      redirect: "follow",
      signal: controller.signal,
    });

    if (resp.ok) {
      const text = (await resp.text()).trim();
      if (text.startsWith("@")) {
        const keyMatch = text.match(/^@[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,/);
        return {
          bibtex: text,
          citationKey: keyMatch ? keyMatch[1] : parsed.id,
          identifier: parsed.id,
          kind: parsed.kind,
        };
      }
    }

    if (parsed.kind === "arxiv") {
      const atomResp = await fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(parsed.id)}`, {
        signal: controller.signal,
      });
      if (atomResp.ok) {
        const xml = await atomResp.text();
        const title = (xml.match(/<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/)?.[1] || "Untitled").replace(/\s+/g, " ").trim();
        const authors = Array.from(xml.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)).map((m) => m[1].trim());
        const published = xml.match(/<published>(\d{4})/)?.[1] || String(new Date().getFullYear());
        const firstAuthorLast = (authors[0]?.split(/\s+/).pop() || "arxiv").toLowerCase().replace(/[^a-z0-9]/g, "");
        const key = `${firstAuthorLast}${published}_${parsed.id.replace(".", "_")}`;
        const bibtex = `@article{${key},
  title         = {${title}},
  author        = {${authors.join(" and ") || "Unknown"}},
  year          = {${published}},
  eprint        = {${parsed.id}},
  archivePrefix = {arXiv},
  doi           = {${parsed.doi}}
}`;
        return {
          bibtex,
          citationKey: key,
          identifier: parsed.id,
          kind: "arxiv",
        };
      }
    }

    throw new Error(`Failed to resolve BibTeX for "${rawIdentifier}" (HTTP ${resp.status})`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extracts all citation keys defined in a .bib file string.
 */
export function extractBibKeys(bibContent: string): string[] {
  const keys: string[] = [];
  const regex = /@[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(bibContent)) !== null) {
    if (match[1].toLowerCase() !== "string" && match[1].toLowerCase() !== "preamble") {
      keys.push(match[1]);
    }
  }
  return keys;
}

/**
 * Appends a BibTeX entry if its citation key does not already exist in the .bib file.
 */
export function appendBibtexIfMissing(
  existingBibContent: string,
  newBibEntry: string,
  citationKey: string
): { content: string; added: boolean } {
  const existingKeys = new Set(extractBibKeys(existingBibContent).map((k) => k.toLowerCase()));
  if (existingKeys.has(citationKey.toLowerCase())) {
    return { content: existingBibContent, added: false };
  }
  const separator = existingBibContent.trim() ? "\n\n" : "";
  return {
    content: `${existingBibContent.trimEnd()}${separator}${newBibEntry.trim()}\n`,
    added: true,
  };
}
