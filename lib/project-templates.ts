import * as fs from "fs";
import * as path from "path";
import { writeProjectSettings } from "./project-settings.ts";

export type StarterTemplateId = "blank" | "article" | "ieee" | "llncs" | "beamer" | "resume";

export interface TemplateMetadata {
  id: StarterTemplateId;
  label: string;
  description: string;
  engine: "pdflatex" | "xelatex";
  mainFile: string;
  files: Record<string, string>;
}

export const STARTER_TEMPLATES: Record<StarterTemplateId, TemplateMetadata> = {
  blank: {
    id: "blank",
    label: "Blank Project",
    description: "Minimal LaTeX document ready for writing",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,graphicx}

\\title{Untitled Document}
\\author{Author Name}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Introduction}
Start writing here.

\\end{document}
`,
    },
  },
  article: {
    id: "article",
    label: "Academic Article + BibTeX",
    description: "Modular paper layout with sections/ and references.bib",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,graphicx,hyperref,microtype}

\\title{Research Paper Title}
\\author{First Author \\and Second Author}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
Concise summary of the contribution and key findings.
\\end{abstract}

\\input{sections/01_intro}

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`,
      "sections/01_intro.tex": `\\section{Introduction}
This modular template separates chapters into \\texttt{sections/} and citations into \\texttt{references.bib} \\cite{knuth1984texbook}.
`,
      "references.bib": `@book{knuth1984texbook,
  title     = {The TeXbook},
  author    = {Knuth, Donald Ervin},
  year      = {1984},
  publisher = {Addison-Wesley}
}
`,
    },
  },
  ieee: {
    id: "ieee",
    label: "IEEE Conference / Transactions",
    description: "Two-column IEEEtran conference template with BibTeX",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[conference]{IEEEtran}
\\usepackage{cite}
\\usepackage{amsmath,amssymb,amsfonts}
\\usepackage{graphicx}
\\usepackage{textcomp}
\\usepackage{xcolor}

\\begin{document}

\\title{Paper Title for IEEE Conference}

\\author{\\IEEEauthorblockN{Author Name}
\\IEEEauthorblockA{\\textit{Department, University} \\\\
City, Country \\\\
email@example.com}}

\\maketitle

\\begin{abstract}
Brief abstract summarizing problem, approach, and quantitative results.
\\end{abstract}

\\begin{IEEEkeywords}
component, formatting, style, styling
\\end{IEEEkeywords}

\\section{Introduction}
Write your introduction here \\cite{ieee_example}.

\\bibliographystyle{IEEEtran}
\\bibliography{references}
\\end{document}
`,
      "references.bib": `@article{ieee_example,
  author  = {Doe, Jane},
  title   = {Sample IEEE Reference},
  journal = {IEEE Transactions on Computers},
  year    = {2025},
  volume  = {74},
  number  = {1},
  pages   = {1--10}
}
`,
    },
  },
  llncs: {
    id: "llncs",
    label: "Springer LNCS",
    description: "Springer Lecture Notes in Computer Science (llncs.cls)",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[runningheads]{llncs}
\\usepackage{graphicx}
\\usepackage{amsmath,amssymb}

\\begin{document}
\\title{Contribution Title}
\\author{First Author\\inst{1} \\and Second Author\\inst{1}}
\\institute{Institution Name, City, Country \\\\ \\email{author@example.com}}
\\maketitle

\\begin{abstract}
The abstract should briefly summarize the contents of the paper in 150--250 words.
\\keywords{First keyword \\and Second keyword}
\\end{abstract}

\\section{Introduction}
LNCS paper content goes here.

\\bibliographystyle{splncs04}
\\bibliography{references}
\\end{document}
`,
      "references.bib": `@inproceedings{lncs_ref,
  author    = {Smith, Alex},
  title     = {Foundations of Distributed Systems},
  booktitle = {Proceedings of LNCS},
  year      = {2025},
  pages     = {12--24}
}
`,
    },
  },
  beamer: {
    id: "beamer",
    label: "Beamer Presentation",
    description: "Clean academic slide deck with Madrid theme",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass{beamer}
\\usetheme{Madrid}
\\usepackage{amsmath,amssymb,graphicx}

\\title{Presentation Title}
\\author{Presenter Name}
\\institute{Organization}
\\date{\\today}

\\begin{document}

\\frame{\\titlepage}

\\begin{frame}{Outline}
\\tableofcontents
\\end{frame}

\\section{Motivation}
\\begin{frame}{Key Motivation}
\\begin{itemize}
  \\item Problem statement
  \\item Core insight
  \\item Quantitative impact
\\end{itemize}
\\end{frame}

\\end{document}
`,
    },
  },
  resume: {
    id: "resume",
    label: "Single-Page ATS Resume",
    description: "Clean 1-page resume layout with XeLaTeX",
    engine: "xelatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[10pt,letterpaper]{article}
\\usepackage[top=0.45in,bottom=0.45in,left=0.5in,right=0.5in]{geometry}
\\usepackage{enumitem}
\\usepackage[hidelinks]{hyperref}
\\usepackage{titlesec}

\\pagestyle{empty}
\\titleformat{\\section}{\\large\\bfseries\\uppercase}{}{0em}{}[\\titlerule]
\\titlespacing*{\\section}{0pt}{8pt}{4pt}
\\setlist[itemize]{nosep,leftmargin=1.2em}

\\begin{document}

\\begin{center}
  {\\LARGE\\textbf{Jane Doe}}\\\\[3pt]
  \\small San Francisco, CA \\textbullet{} jane@example.com \\textbullet{} github.com/janedoe
\\end{center}

\\section{Experience}
\\textbf{Senior Software Engineer} \\hfill 2023 -- Present\\\\
\\textit{Acme Systems}
\\begin{itemize}
  \\item Architected distributed compilation pipelines reducing P95 latency by 62\\%.
\\end{itemize}

\\section{Education}
\\textbf{B.S. in Computer Science} \\hfill 2019 -- 2023\\\\
\\textit{State University}

\\section{Skills}
Go, TypeScript, Next.js, PostgreSQL, Docker, Kubernetes, LaTeX

\\end{document}
`,
    },
  },
};

/**
 * Copies a directory recursively while skipping .git and transient build artifacts.
 */
export function copyProjectTreeClean(sourceDir: string, targetDir: string): number {
  const skipExt = new Set([
    ".aux", ".log", ".out", ".fls", ".fdb_latexmk",
    ".synctex.gz", ".xdv", ".toc", ".nav", ".snm", ".bcf", ".run.xml",
  ]);
  let fileCount = 0;

  const walk = (src: string, dst: string) => {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".next" || entry.name === ".DS_Store") continue;
      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);
      if (entry.isDirectory()) {
        walk(srcPath, dstPath);
      } else {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".synctex.gz") || skipExt.has(path.extname(lower))) continue;
        fs.copyFileSync(srcPath, dstPath);
        fileCount++;
      }
    }
  };

  walk(sourceDir, targetDir);
  return fileCount;
}

/**
 * Populates a new project directory from either an existing project or a starter template.
 */
export function createProjectFromTemplateOrClone(params: {
  repoRoot: string;
  targetName: string;
  sourceProject?: string;
  templateId?: StarterTemplateId;
  description?: string;
}): { fileCount: number; mainFile: string; engine: string } {
  const { repoRoot, targetName, sourceProject, templateId = "blank", description = "" } = params;
  const targetDir = path.join(repoRoot, targetName);

  if (sourceProject) {
    const sourceDir = path.join(repoRoot, sourceProject);
    if (!fs.existsSync(sourceDir)) {
      throw new Error(`Source project "${sourceProject}" not found`);
    }
    const fileCount = copyProjectTreeClean(sourceDir, targetDir);
    const settings = writeProjectSettings(
      targetName,
      { description: description || `Cloned from ${sourceProject}` },
      repoRoot
    );
    return {
      fileCount,
      mainFile: settings.mainFile || "main.tex",
      engine: settings.engine || "auto",
    };
  }

  const template = STARTER_TEMPLATES[templateId] || STARTER_TEMPLATES.blank;
  fs.mkdirSync(targetDir, { recursive: true });
  let fileCount = 0;
  for (const [relPath, content] of Object.entries(template.files)) {
    const absPath = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf-8");
    fileCount++;
  }

  writeProjectSettings(
    targetName,
    {
      description: description || template.description,
      branch: process.env.DEFAULT_BRANCH || "main",
      engine: template.engine,
      compileTarget: "root",
      mainFile: template.mainFile,
      rootFile: template.mainFile,
    },
    repoRoot
  );

  return { fileCount, mainFile: template.mainFile, engine: template.engine };
}
