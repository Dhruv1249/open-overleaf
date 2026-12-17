import * as fs from "fs";
import * as path from "path";
import { execFileAsync, getProjectsDir, resolveSafePath, commitPullAndPush } from "../git.ts";
import { findBinaryPath } from "../../latex-engine.ts";
import { readProjectSettings, writeProjectSettings } from "../../project-settings.ts";
import type { ToolDefinition } from "../types.ts";

export const envToolDefinitions: ToolDefinition[] = [
  {
    name: "get_compiler_environment",
    description: "Inspects the Overleaf LaTeX compilation environment. Returns available compiler engines (pdflatex, xelatex, lualatex, latexmk), bibliography/utility binaries, installed system fonts (via fc-list), and checks LaTeX packages/classes (.sty, .cls, .bst, .def, .tex) via kpsewhich.",
    inputSchema: {
      type: "object",
      properties: {
        queryFont: { type: "string", description: "Optional font family name to search for (e.g. 'Times', 'Liberation', 'Roboto', 'Arial')" },
        checkPackage: { type: "string", description: "Optional LaTeX package, class, or style name to test for presence (e.g. 'microtype', 'llncs', 'IEEEtran', 'IEEEtran.cls')" },
        checkPackages: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of multiple LaTeX packages/classes to check in one call",
        },
      },
    },
  },
  {
    name: "get_user_profile",
    description: "Retrieves candidate profile, experience bank, skills, education, projects, or Quick Fill form answers stored under profile/ (PROFILE.md, profile.json, quick_fill.json, profile_vars.tex). profile/profile.json and profile/quick_fill.json are 2-way synced with Job-cruiser DB; edit those two JSON files when updating candidate or Quick Fill data in Overleaf.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the target LaTeX project" },
        format: { type: "string", enum: ["markdown", "json", "latex"], description: "Desired output format (default: markdown)" },
        section: { type: "string", enum: ["all", "summary", "skills", "experiences", "projects", "education", "contact", "links", "quick_fill"], description: "Specific section to retrieve (default: all)" },
      },
    },
  },
  {
    name: "get_project_settings",
    description: "Retrieves compiler and project settings (engine, compiler, mainFile, rootFile, shellEscape, haltOnError, draftMode, mode) from .overleaf.json.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "update_project_settings",
    description: "Updates project settings (.overleaf.json) including compilation engine, mainFile, rootFile, shellEscape, haltOnError, and draftMode, and commits to Git.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string", description: "Name of the LaTeX project" },
        settings: { type: "object", description: "Settings dictionary to merge and store" },
      },
      required: ["projectName", "settings"],
    },
  },
];

const KNOWN_TEX_EXT_RE = /\.(sty|cls|bst|def|fd|tex|cfg|clo|bbx|cbx|lbx)$/i;

interface PackageProbeResult {
  query: string;
  found: boolean;
  path?: string;
  matchedFiles: string[];
  type?: string;
}

/**
 * Checks whether a LaTeX package, document class, or bibliography style is installed via kpsewhich.
 */
async function probeTexPackage(rawName: string): Promise<PackageProbeResult> {
  const cleaned = rawName.trim();
  const candidates = KNOWN_TEX_EXT_RE.test(cleaned)
    ? [cleaned]
    : [`${cleaned}.sty`, `${cleaned}.cls`, `${cleaned}.bst`, `${cleaned}.def`, `${cleaned}.tex`];

  const matchedFiles: string[] = [];
  try {
    // kpsewhich returns exit code 1 if ANY candidate is missing, so run with -all or ignore non-zero exit when stdout has matches
    const { stdout } = await execFileAsync("kpsewhich", candidates).catch((err: any) => ({
      stdout: err?.stdout || "",
    }));
    for (const line of String(stdout).split("\n").map((l) => l.trim()).filter(Boolean)) {
      matchedFiles.push(line);
    }
  } catch {}

  const firstMatch = matchedFiles[0];
  let type: string | undefined;
  if (firstMatch) {
    const ext = path.extname(firstMatch).toLowerCase();
    type = ext === ".cls" ? "class" : ext === ".sty" ? "package" : ext === ".bst" ? "bibtex-style" : ext.slice(1);
  }

  return {
    query: cleaned,
    found: matchedFiles.length > 0,
    path: firstMatch,
    matchedFiles,
    type,
  };
}

function resolveDefaultProjectName(): string {
  const projectsDirectory = getProjectsDir();
  if (!fs.existsSync(projectsDirectory)) {
    return "job_applications";
  }
  const discoveredProjects = fs.readdirSync(projectsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);

  for (const candidateProject of discoveredProjects) {
    const profileFolder = path.join(projectsDirectory, candidateProject, "profile");
    if (fs.existsSync(profileFolder)) {
      return candidateProject;
    }
  }

  if (discoveredProjects.includes("job_applications")) {
    return "job_applications";
  }

  return discoveredProjects[0] || "job_applications";
}

function extractMarkdownSection(fullMarkdownContent: string, sectionKey: string): string {
  const sectionHeaderMapping: Record<string, string> = {
    summary: "## Professional Summary",
    skills: "## Core Skills & Technologies",
    experiences: "## Work Experience",
    projects: "## Technical Projects",
    education: "## Education & Academics",
    contact: "## Personal Information",
    links: "## Personal Information",
  };

  const targetHeader = sectionHeaderMapping[sectionKey.toLowerCase()];
  if (!targetHeader || !fullMarkdownContent.includes(targetHeader)) {
    return fullMarkdownContent;
  }

  const startingIndex = fullMarkdownContent.indexOf(targetHeader);
  const nextHeaderIndex = fullMarkdownContent.indexOf("\n## ", startingIndex + targetHeader.length);
  if (nextHeaderIndex !== -1) {
    return fullMarkdownContent.slice(startingIndex, nextHeaderIndex).trim();
  }
  return fullMarkdownContent.slice(startingIndex).trim();
}

export async function handleEnvTool(name: string, args: Record<string, any>): Promise<any> {
  if (name === "get_compiler_environment") {
    const queryFont = args?.queryFont ? String(args.queryFont).toLowerCase() : null;
    const checkPackage = args?.checkPackage ? String(args.checkPackage).trim() : null;
    const checkPackages: string[] = Array.isArray(args?.checkPackages)
      ? args.checkPackages.map((p: any) => String(p).trim()).filter(Boolean)
      : [];

    const engines: Record<string, boolean> = {
      pdflatex: Boolean(await findBinaryPath("pdflatex")),
      xelatex: Boolean(await findBinaryPath("xelatex")),
      lualatex: Boolean(await findBinaryPath("lualatex")),
      latexmk: Boolean(await findBinaryPath("latexmk")),
    };

    const utilities: Record<string, boolean> = {
      bibtex: Boolean(await findBinaryPath("bibtex")),
      biber: Boolean(await findBinaryPath("biber")),
      makeindex: Boolean(await findBinaryPath("makeindex")),
      texcount: Boolean(await findBinaryPath("texcount")),
      synctex: Boolean(await findBinaryPath("synctex")),
      pdftoppm: Boolean(await findBinaryPath("pdftoppm")),
      pdfinfo: Boolean(await findBinaryPath("pdfinfo")),
      convert: Boolean(await findBinaryPath("convert")),
      chktex: Boolean(await findBinaryPath("chktex")),
      texlab: Boolean(await findBinaryPath("texlab")),
      gs: Boolean(await findBinaryPath("gs")),
      git: Boolean(await findBinaryPath("git")),
    };

    let matchingFonts: string[] = [];
    let sampleFonts: string[] = [];
    let totalFontsCount = 0;
    try {
      const { stdout: fontList } = await execFileAsync("fc-list", [":", "family"]);
      const uniqueFamilies = Array.from(
        new Set(
          fontList
            .split("\n")
            .map((f) => f.trim().split(",")[0].trim())
            .filter(Boolean)
        )
      ).sort();

      totalFontsCount = uniqueFamilies.length;
      if (queryFont) {
        matchingFonts = uniqueFamilies.filter((f) => f.toLowerCase().includes(queryFont));
      }
      sampleFonts = uniqueFamilies.slice(0, 40);
    } catch {
      sampleFonts = ["Standard TeX Live Fonts (Computer Modern, Latin Modern, TeX Gyre)"];
    }

    let singleProbe: PackageProbeResult | undefined;
    if (checkPackage) {
      singleProbe = await probeTexPackage(checkPackage);
    }

    let batchProbes: Record<string, PackageProbeResult> | undefined;
    if (checkPackages.length > 0) {
      batchProbes = {};
      for (const pkg of checkPackages) {
        batchProbes[pkg] = await probeTexPackage(pkg);
      }
    }

    return {
      engines,
      utilities,
      installedFontsCount: totalFontsCount || undefined,
      sampleInstalledFonts: sampleFonts,
      ...(queryFont ? { queryFont, matchingFonts, fontFound: matchingFonts.length > 0 } : {}),
      ...(singleProbe
        ? {
            checkPackage: singleProbe.query,
            packageFound: singleProbe.found,
            packagePath: singleProbe.path,
            packageType: singleProbe.type,
            matchedFiles: singleProbe.matchedFiles,
          }
        : {}),
      ...(batchProbes ? { packages: batchProbes } : {}),
    };
  }

  if (name === "get_user_profile") {
    const requestedProject = args?.projectName ? String(args.projectName) : resolveDefaultProjectName();
    const outputFormat = String(args?.format || "markdown").toLowerCase();
    const targetSection = String(args?.section || "all").toLowerCase();

    const jsonProfilePath = resolveSafePath(requestedProject, "profile/profile.json");
    const quickFillPath = resolveSafePath(requestedProject, "profile/quick_fill.json");
    const markdownProfilePath = resolveSafePath(requestedProject, "profile/PROFILE.md");
    const markdownProfilePathLower = resolveSafePath(requestedProject, "profile/profile.md");
    const resolvedMarkdownPath = fs.existsSync(markdownProfilePath) ? markdownProfilePath : markdownProfilePathLower;
    const latexVariablesPath = resolveSafePath(requestedProject, "profile/profile_vars.tex");
    const latexVariablesPathAlt = resolveSafePath(requestedProject, "profile/profile.tex");
    const resolvedLatexPath = fs.existsSync(latexVariablesPath) ? latexVariablesPath : latexVariablesPathAlt;

    let parsedCandidateProfile: any = null;
    if (fs.existsSync(jsonProfilePath)) {
      try {
        parsedCandidateProfile = JSON.parse(fs.readFileSync(jsonProfilePath, "utf-8"));
      } catch (jsonParseError: any) {
        console.warn(`[MCP Server] Failed parsing profile.json: ${jsonParseError.message}`);
      }
    }

    let parsedQuickFill: any = null;
    if (fs.existsSync(quickFillPath)) {
      try {
        parsedQuickFill = JSON.parse(fs.readFileSync(quickFillPath, "utf-8"));
      } catch (quickFillParseError: any) {
        console.warn(`[MCP Server] Failed parsing quick_fill.json: ${quickFillParseError.message}`);
      }
    }

    if (outputFormat === "latex") {
      if (!fs.existsSync(resolvedLatexPath)) {
        throw new Error(`Profile LaTeX variables not found in project '${requestedProject}' at 'profile/profile_vars.tex'. Ensure candidate profile has been synchronized from Job-cruiser backend (POST /api/overleaf/sync-profile).`);
      }
      return {
        projectName: requestedProject,
        format: "latex",
        content: fs.readFileSync(resolvedLatexPath, "utf-8"),
      };
    }

    if (outputFormat === "json") {
      if (targetSection === "quick_fill") {
        if (!parsedQuickFill && !parsedCandidateProfile) {
          throw new Error(`Quick Fill JSON not found in project '${requestedProject}' at 'profile/quick_fill.json'. Ensure candidate profile has been synchronized from Job-cruiser backend (POST /api/overleaf/sync-profile).`);
        }
        return {
          projectName: requestedProject,
          format: "json",
          section: "quick_fill",
          data: parsedQuickFill ?? parsedCandidateProfile?.custom_form_answers ?? {},
        };
      }
      if (!parsedCandidateProfile) {
        throw new Error(`Profile JSON not found in project '${requestedProject}' at 'profile/profile.json'. Ensure candidate profile has been synchronized from Job-cruiser backend (POST /api/overleaf/sync-profile).`);
      }
      const effectiveQuickFill = parsedQuickFill ?? parsedCandidateProfile.custom_form_answers ?? {};
      if (targetSection !== "all") {
        const sectionDataMapping: Record<string, any> = {
          summary: parsedCandidateProfile.bio_summary || parsedCandidateProfile.summary || "",
          skills: parsedCandidateProfile.skills || [],
          experiences: parsedCandidateProfile.experiences || [],
          projects: parsedCandidateProfile.projects || [],
          education: parsedCandidateProfile.education || [],
          quick_fill: effectiveQuickFill,
          contact: {
            name: parsedCandidateProfile.name,
            headline: parsedCandidateProfile.professional_headline,
            email: parsedCandidateProfile.email,
            phone: parsedCandidateProfile.phone,
            location: parsedCandidateProfile.location,
            country: parsedCandidateProfile.country,
          },
          links: {
            linkedin: parsedCandidateProfile.linkedin_url,
            github: parsedCandidateProfile.github_url,
            portfolio: parsedCandidateProfile.portfolio_url,
            customLinks: parsedCandidateProfile.custom_links,
          },
        };
        const resolvedSectionData = sectionDataMapping[targetSection] ?? parsedCandidateProfile[targetSection] ?? null;
        return {
          projectName: requestedProject,
          format: "json",
          section: targetSection,
          data: resolvedSectionData,
        };
      }
      return {
        projectName: requestedProject,
        format: "json",
        profile: {
          ...parsedCandidateProfile,
          custom_form_answers: effectiveQuickFill,
        },
      };
    }

    if (fs.existsSync(resolvedMarkdownPath)) {
      const completeMarkdownContent = fs.readFileSync(resolvedMarkdownPath, "utf-8");
      if (targetSection === "all") {
        return {
          projectName: requestedProject,
          format: "markdown",
          content: completeMarkdownContent,
        };
      }
      const filteredSectionMarkdown = extractMarkdownSection(completeMarkdownContent, targetSection);
      return {
        projectName: requestedProject,
        format: "markdown",
        section: targetSection,
        content: filteredSectionMarkdown,
      };
    }

    if (parsedCandidateProfile) {
      return {
        projectName: requestedProject,
        format: "json",
        note: "Markdown profile file not found; falling back to structured JSON profile.",
        profile: parsedCandidateProfile,
      };
    }

    throw new Error(`Candidate profile not found in project '${requestedProject}' (checked 'profile/PROFILE.md' and 'profile/profile.json'). Trigger a profile synchronization from Job-cruiser backend (POST /api/overleaf/sync-profile) to populate the experience bank.`);
  }

  if (name === "get_project_settings") {
    const projectName = String(args?.projectName);
    resolveSafePath(projectName, ".");
    const settings = readProjectSettings(projectName, getProjectsDir());
    return { settings };
  }

  if (name === "update_project_settings") {
    const projectName = String(args?.projectName);
    const settings = args?.settings;
    if (!settings || typeof settings !== "object") {
      throw new Error("settings object required");
    }
    resolveSafePath(projectName, ".");
    let saved: any = null;
    await commitPullAndPush(`mcp: update settings for ${projectName}`, () => {
      saved = writeProjectSettings(projectName, settings, getProjectsDir());
    });
    return { message: `Settings updated for project ${projectName}`, settings: saved };
  }

  throw new Error(`Unknown env tool: ${name}`);
}
