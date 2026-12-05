import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { STARTER_TEMPLATES, createProjectFromTemplateOrClone } from "../lib/project-templates.ts";
import { normalizeCitationIdentifier, extractBibKeys, appendBibtexIfMissing } from "../lib/bibtex-helper.ts";
import { auditLatexProject } from "../lib/project-audit.ts";
import { parseSynctexViewOutput, parseSynctexEditOutput } from "../lib/synctex.ts";
import { searchInProjectDir } from "../lib/project-search.ts";
import { createTransferTicket, verifyTransferTicket } from "../lib/transfer-token.ts";
import { allToolDefinitions } from "../lib/mcp/registry.ts";
import { ensureDefaultRootIfMainTex, readProjectSettings, writeProjectSettings } from "../lib/project-settings.ts";
import { buildFallbackLatexDiff, injectDiffPreamble } from "../lib/latex-diff.ts";
import { indexProjectSymbols, parseBibEntries } from "../lib/project-symbols.ts";
import { maskLatexNonProse } from "../lib/spellcheck.ts";
import { buildArxivSubmissionBundle, stripLatexCommentsPreserveMagic } from "../lib/arxiv-bundler.ts";
import { parseTexcountOutput } from "../lib/texcount.ts";
import { extractZipBuffer } from "../lib/zip.ts";

test("starter templates and project clone skip compiled artifacts", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oo-phase2-tpl-"));
  try {
    const created = createProjectFromTemplateOrClone({
      repoRoot: tmpRoot,
      targetName: "paper-ieee",
      templateId: "ieee",
      description: "IEEE test paper",
    });
    assert.equal(created.engine, "pdflatex");
    assert.ok(fs.existsSync(path.join(tmpRoot, "paper-ieee", "main.tex")));
    assert.ok(fs.existsSync(path.join(tmpRoot, "paper-ieee", "references.bib")));
    assert.ok(STARTER_TEMPLATES.llncs);
    assert.ok(STARTER_TEMPLATES.beamer);
    assert.ok(STARTER_TEMPLATES.resume);

    // Add build junk and ensure clone strips it
    fs.writeFileSync(path.join(tmpRoot, "paper-ieee", "main.aux"), "junk");
    fs.writeFileSync(path.join(tmpRoot, "paper-ieee", "main.log"), "junk");
    const cloned = createProjectFromTemplateOrClone({
      repoRoot: tmpRoot,
      targetName: "paper-copy",
      sourceProject: "paper-ieee",
    });
    assert.ok(cloned.fileCount >= 2);
    assert.ok(fs.existsSync(path.join(tmpRoot, "paper-copy", "main.tex")));
    assert.equal(fs.existsSync(path.join(tmpRoot, "paper-copy", "main.aux")), false);
    assert.equal(fs.existsSync(path.join(tmpRoot, "paper-copy", "main.log")), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("citation normalizer handles DOIs and arXiv IDs and deduplicates BibTeX", () => {
  const doiRes = normalizeCitationIdentifier("https://doi.org/10.1145/3292500.3330919");
  assert.equal(doiRes.kind, "doi");
  assert.equal(doiRes.doi, "10.1145/3292500.3330919");

  const arxivRes = normalizeCitationIdentifier("https://arxiv.org/abs/2301.07041v2");
  assert.equal(arxivRes.kind, "arxiv");
  assert.equal(arxivRes.id, "2301.07041");
  assert.equal(arxivRes.doi, "10.48550/arXiv.2301.07041");

  const existing = "@article{smith2024,\n  title={Existing}\n}\n";
  const keys = extractBibKeys(existing);
  assert.deepEqual(keys, ["smith2024"]);

  const duplicate = appendBibtexIfMissing(existing, "@article{smith2024, title={Dup}}", "smith2024");
  assert.equal(duplicate.added, false);

  const appended = appendBibtexIfMissing(existing, "@article{jones2025, title={New}}", "jones2025");
  assert.equal(appended.added, true);
  assert.ok(appended.content.includes("jones2025"));
});

test("project audit detects missing images, undefined cites/refs, and unused bib keys", () => {
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), "oo-phase2-audit-"));
  try {
    fs.writeFileSync(
      path.join(tmpProject, "main.tex"),
      `\\documentclass{article}
\\begin{document}
\\section{Intro}\\label{sec:intro}
See Section~\\ref{sec:missing} and work~\\cite{valid2024,missingCite}.
\\includegraphics{figures/missing_fig}
\\bibliography{references}
\\end{document}
`
    );
    fs.writeFileSync(
      path.join(tmpProject, "references.bib"),
      `@article{valid2024, title={Valid}}\n@article{unused2020, title={Unused}}\n`
    );

    const report = auditLatexProject({
      projectDir: tmpProject,
      projectName: "audit-test",
      mainFile: "main.tex",
    });

    assert.equal(report.ok, false);
    assert.ok(report.missingAssets.some((m) => m.target === "figures/missing_fig" && m.kind === "image"));
    assert.deepEqual(report.undefinedCitations, ["missingCite"]);
    assert.deepEqual(report.undefinedReferences, ["sec:missing"]);
    assert.deepEqual(report.unusedBibKeys, ["unused2020"]);
  } finally {
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("synctex parsers extract coordinates and relative paths accurately", () => {
  const fwd = parseSynctexViewOutput(`SyncTeX result begin\nOutput:main.pdf\nPage:3\nx:112.5\ny:420.25\nW:280.0\nH:14.2\nSyncTeX result end`);
  assert.equal(fwd.ok, true);
  assert.equal(fwd.page, 3);
  assert.equal(fwd.x, 112.5);
  assert.equal(fwd.y, 420.25);

  const inv = parseSynctexEditOutput(
    `SyncTeX result begin\nInput:/tmp/oo-compile/demo/sections/intro.tex\nLine:42\nColumn:7\nSyncTeX result end`,
    "/tmp/oo-compile/demo"
  );
  assert.equal(inv.ok, true);
  assert.equal(inv.file, "sections/intro.tex");
  assert.equal(inv.line, 42);
  assert.equal(inv.column, 7);
});

test("project search indexes tex and mermaid files while skipping dotfiles", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo-phase2-search-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "main.tex"), "\\section{Architecture}\nHello world\n");
    fs.writeFileSync(path.join(tmpDir, "arch.mmd"), "flowchart LR\nA[Architecture] --> B[End]\n");
    fs.mkdirSync(path.join(tmpDir, ".git"));
    fs.writeFileSync(path.join(tmpDir, ".git", "config"), "Architecture");

    const res = searchInProjectDir({ projectDir: tmpDir, query: "Architecture" });
    assert.equal(res.totalMatches, 2);
    assert.ok(res.matches.some((m) => m.file === "main.tex"));
    assert.ok(res.matches.some((m) => m.file === "arch.mmd"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("share transfer tickets support long TTLs and verify cleanly", () => {
  const { ticket, expiresAt } = createTransferTicket(
    { project: "demo-paper", action: "share-project", mainFile: "main.tex" },
    7 * 86400
  );
  const payload = verifyTransferTicket(ticket);
  assert.ok(payload);
  assert.equal(payload.action, "share-project");
  assert.equal(payload.project, "demo-paper");
  assert.ok(expiresAt > Date.now() + 6 * 86400 * 1000);
});

test("MCP tool registry includes all Phase 2 academic and workflow tools", () => {
  const names = new Set(allToolDefinitions.map((t) => t.name));
  for (const required of [
    "clone_project",
    "fetch_doi_bibtex",
    "audit_project",
    "generate_diff_pdf",
    "create_share_link",
  ]) {
    assert.ok(names.has(required), `Missing MCP tool: ${required}`);
  }
});

test("main.tex automatically becomes default root with compileTarget=root and can be changed later", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oo-phase2-root-"));
  try {
    // 1. Project without .overleaf.json but with main.tex
    const bareProj = path.join(tmpRoot, "bare-proj");
    fs.mkdirSync(bareProj, { recursive: true });
    fs.writeFileSync(path.join(bareProj, "main.tex"), "\\documentclass{article}");

    const bareSettings = readProjectSettings("bare-proj", tmpRoot);
    assert.ok(bareSettings);
    assert.equal(bareSettings.rootFile, "main.tex");
    assert.equal(bareSettings.compileTarget, "root");

    // 2. Empty project gets main.tex created later -> auto-sets root
    const emptyProj = path.join(tmpRoot, "late-main");
    fs.mkdirSync(emptyProj, { recursive: true });
    writeProjectSettings("late-main", { engine: "auto" }, tmpRoot);
    fs.writeFileSync(path.join(emptyProj, "main.tex"), "\\documentclass{article}");
    ensureDefaultRootIfMainTex("late-main", "main.tex", tmpRoot);

    const afterCreate = readProjectSettings("late-main", tmpRoot);
    assert.ok(afterCreate);
    assert.equal(afterCreate.rootFile, "main.tex");
    assert.equal(afterCreate.compileTarget, "root");

    // 3. Changing compileTarget to current and rootFile to paper.tex persists permanently
    writeProjectSettings("late-main", { compileTarget: "current", rootFile: "paper.tex" }, tmpRoot);
    const updated = readProjectSettings("late-main", tmpRoot);
    assert.ok(updated);
    assert.equal(updated.compileTarget, "current");
    assert.equal(updated.rootFile, "paper.tex");

    // 4. Clearing rootFile explicitly keeps it null even though main.tex exists
    writeProjectSettings("late-main", { rootFile: null }, tmpRoot);
    const cleared = readProjectSettings("late-main", tmpRoot);
    assert.ok(cleared);
    assert.equal(cleared.rootFile, null);
    assert.equal(cleared.rootManuallyCleared, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("fallback LaTeX diff generates compilable DIFdel/DIFadd markup and preamble macros", () => {
  const oldTex = "\\section{Intro}\nOld sentence here.\n";
  const newTex = "\\section{Intro}\nNew improved sentence here.\n";
  const diffBody = buildFallbackLatexDiff(oldTex, newTex);
  assert.ok(diffBody.includes("\\DIFdel{Old sentence here.}"));
  assert.ok(diffBody.includes("\\DIFadd{New improved sentence here.}"));

  const rootDoc = "\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n";
  const wrapped = injectDiffPreamble(rootDoc);
  assert.ok(wrapped.includes("\\providecommand{\\DIFadd}"));
  assert.ok(wrapped.includes("\\usepackage[normalem]{ulem}"));
});

test("project symbol indexer extracts cross-file labels, BibTeX metadata, macros, and files", () => {
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), "oo-phase3-sym-"));
  try {
    fs.mkdirSync(path.join(tmpProj, "sections"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "figures"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpProj, "main.tex"),
      `\\newcommand{\\vect}[1]{\\mathbf{#1}}
\\section{Overview}\\label{sec:overview}
\\input{sections/method}
`
    );
    fs.writeFileSync(
      path.join(tmpProj, "sections", "method.tex"),
      `\\section{Methodology}\\label{sec:method}\n\\includegraphics{figures/arch.png}\n`
    );
    fs.writeFileSync(
      path.join(tmpProj, "references.bib"),
      `@inproceedings{vaswani2017,\n  author={Vaswani, Ashish},\n  title={Attention Is All You Need},\n  year={2017}\n}\n`
    );
    fs.writeFileSync(path.join(tmpProj, "figures", "arch.png"), "png");

    const parsedBib = parseBibEntries(fs.readFileSync(path.join(tmpProj, "references.bib"), "utf-8"), "references.bib");
    assert.equal(parsedBib.length, 1);
    assert.equal(parsedBib[0].year, "2017");

    const idx = indexProjectSymbols(tmpProj);
    assert.ok(idx.labels.some((l) => l.name === "sec:method" && l.file === "sections/method.tex"));
    assert.ok(idx.citations.some((c) => c.key === "vaswani2017" && c.title.includes("Attention")));
    assert.ok(idx.commands.some((c) => c.name === "vect" && c.argCount === 1));
    assert.ok(idx.imageFiles.includes("figures/arch.png"));
    assert.ok(idx.texFiles.includes("sections/method.tex"));
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }
});

test("spellcheck LaTeX masker preserves offsets while ignoring math, commands, and cite/ref keys", () => {
  const sample = "\\section{Intro}\\cite{badkey2025} $\\alpha + badmath$ Normal prose.";
  const masked = maskLatexNonProse(sample);
  assert.equal(masked.length, sample.length);
  assert.ok(!masked.includes("badkey2025"));
  assert.ok(!masked.includes("badmath"));
  assert.ok(masked.endsWith("Normal prose."));
});

test("arXiv submission bundler packages tex, bbl, and referenced graphics while stripping non-essential files", () => {
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), "oo-phase3-arxiv-"));
  const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo-phase3-arxiv-cmp-"));
  try {
    fs.mkdirSync(path.join(tmpProj, "figures"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpProj, "main.tex"),
      `%!TeX program = pdflatex
% draft comment line
\\documentclass{article}
\\begin{document}
\\includegraphics{figures/fig1}
\\end{document}
`
    );
    fs.writeFileSync(path.join(tmpProj, "figures", "fig1.pdf"), "%PDF");
    fs.writeFileSync(path.join(tmpProj, "figures", "unused.png"), "png");
    fs.writeFileSync(path.join(tmpProj, "references.bib"), "@article{a, title={b}}");
    fs.writeFileSync(path.join(compileDir, "main.bbl"), "\\begin{thebibliography}{1}\\end{thebibliography}");

    const stripped = stripLatexCommentsPreserveMagic(fs.readFileSync(path.join(tmpProj, "main.tex"), "utf-8"));
    assert.ok(stripped.includes("%!TeX program = pdflatex"));
    assert.ok(!stripped.includes("draft comment line"));

    const bundle = buildArxivSubmissionBundle({
      projectDir: tmpProj,
      projectName: "my-paper",
      mainFile: "main.tex",
      compileDir,
      stripComments: true,
    });
    assert.equal(bundle.hasBbl, true);
    const archived = extractZipBuffer(bundle.buffer).map((e) => e.path);
    assert.ok(archived.includes("main.tex"));
    assert.ok(archived.includes("main.bbl"));
    assert.ok(archived.includes("figures/fig1.pdf"));
    assert.ok(!archived.includes("references.bib"));
    assert.ok(!archived.includes("figures/unused.png"));
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
    fs.rmSync(compileDir, { recursive: true, force: true });
  }
});

test("parseTexcountOutput extracts totals accurately even when trailing (errors:N) lines appear", () => {
  const sampleBrief = `0+0+0 (0/0/0/0) File: main.tex
41+0+0 (0/0/0/0) Included file: ./sections/01_title_abstract.tex
4833+251+67 (50/9/13/3) Included file: ./sections/02_body.tex
Sum of files: main.tex
4874+251+67 (50/9/13/3) File(s) total: main.tex
(errors:8)`;

  const sampleOneLine = `5192\n(errors:8)\n`;
  const parsed = parseTexcountOutput(sampleBrief, sampleOneLine);
  assert.equal(parsed.wordsInText, 4874);
  assert.equal(parsed.wordsInHeaders, 251);
  assert.equal(parsed.wordsInCaptions, 67);
  assert.equal(parsed.totalWords, 5192);

  const parsedFallback = parseTexcountOutput("", sampleOneLine);
  assert.equal(parsedFallback.totalWords, 5192);
});
