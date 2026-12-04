import * as fs from "fs";
import * as path from "path";

export type EngineOption = "auto" | "pdflatex" | "xelatex" | "lualatex" | "latexmk";
export type CompileMode = "manual" | "debounced" | "live" | "interval";
export type CompileTarget = "current" | "root";

export interface ProjectSettings {
  engine: EngineOption;
  compiler?: EngineOption;
  mode: CompileMode;
  intervalSeconds: number;
  autoSaveSeconds: number;
  compileTarget: CompileTarget;
  rootFile: string | null;
  mainFile?: string | null;
  shellEscape: boolean;
  haltOnError: boolean;
  draftMode: boolean;
  description?: string;
  branch?: string;
}

export const SETTINGS_FILENAME = ".overleaf.json";

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  engine: "auto",
  mode: "debounced",
  intervalSeconds: 30,
  autoSaveSeconds: 3,
  compileTarget: "current",
  rootFile: null,
  mainFile: null,
  shellEscape: false,
  haltOnError: false,
  draftMode: false,
};

const VALID_ENGINES = new Set<string>(["auto", "pdflatex", "xelatex", "lualatex", "latexmk"]);
const VALID_MODES = new Set<string>(["manual", "debounced", "live", "interval"]);

/**
 * Normalizes raw project settings from .overleaf.json or legacy .open-overleaf/project.json,
 * keeping engine/compiler aliases consistent.
 */
export function normalizeProjectSettings(raw: Record<string, any> | null | undefined): ProjectSettings {
  const input = raw && typeof raw === "object" ? raw : {};
  const rawEngine = typeof input.engine === "string"
    ? input.engine
    : typeof input.compiler === "string"
      ? input.compiler
      : DEFAULT_PROJECT_SETTINGS.engine;

  const engine: EngineOption = VALID_ENGINES.has(rawEngine)
    ? (rawEngine as EngineOption)
    : DEFAULT_PROJECT_SETTINGS.engine;

  const rawMode = typeof input.mode === "string"
    ? input.mode
    : typeof input.autoCompileMode === "string"
      ? input.autoCompileMode
      : DEFAULT_PROJECT_SETTINGS.mode;
  const mode: CompileMode = VALID_MODES.has(rawMode)
    ? (rawMode as CompileMode)
    : DEFAULT_PROJECT_SETTINGS.mode;

  const intervalSeconds = typeof input.intervalSeconds === "number" && Number.isFinite(input.intervalSeconds)
    ? Math.max(5, Math.min(3600, Math.round(input.intervalSeconds)))
    : DEFAULT_PROJECT_SETTINGS.intervalSeconds;

  const autoSaveSeconds = typeof input.autoSaveSeconds === "number" && Number.isFinite(input.autoSaveSeconds)
    ? Math.max(0, Math.min(300, Math.round(input.autoSaveSeconds)))
    : DEFAULT_PROJECT_SETTINGS.autoSaveSeconds;

  const compileTarget: CompileTarget = input.compileTarget === "root" ? "root" : "current";
  const rootFile = typeof input.rootFile === "string" && input.rootFile.trim() ? input.rootFile.trim() : null;
  const mainFile = typeof input.mainFile === "string" && input.mainFile.trim() ? input.mainFile.trim() : null;

  const result: ProjectSettings = {
    engine,
    compiler: engine,
    mode,
    intervalSeconds,
    autoSaveSeconds,
    compileTarget,
    rootFile,
    mainFile,
    shellEscape: Boolean(input.shellEscape),
    haltOnError: Boolean(input.haltOnError),
    draftMode: Boolean(input.draftMode),
  };

  if (typeof input.description === "string") {
    result.description = input.description;
  }
  if (typeof input.branch === "string") {
    result.branch = input.branch;
  }

  return result;
}

/**
 * Resolves the root directory containing all projects.
 */
export function resolveProjectsRoot(overrideRoot?: string): string {
  if (overrideRoot) return overrideRoot;
  if (process.env.PROJECTS_DIR) return process.env.PROJECTS_DIR;
  const cwdProjects = path.join(process.cwd(), "projects");
  if (fs.existsSync(cwdProjects)) return cwdProjects;
  if (fs.existsSync("/app/projects")) return "/app/projects";
  return cwdProjects;
}

/**
 * Reads normalized settings for a project from .overleaf.json (falling back to legacy manifest if present).
 */
export function readProjectSettings(projectName: string, overrideRoot?: string): ProjectSettings | null {
  const projectDir = path.resolve(resolveProjectsRoot(overrideRoot), projectName);
  const settingsPath = path.join(projectDir, SETTINGS_FILENAME);
  const legacyPath = path.join(projectDir, ".open-overleaf", "project.json");

  for (const candidate of [settingsPath, legacyPath]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf-8"));
      return normalizeProjectSettings(parsed);
    } catch {
      // Ignore malformed settings file and try fallback
    }
  }
  return null;
}

/**
 * Merges and writes normalized settings to .overleaf.json inside the project directory.
 */
export function writeProjectSettings(
  projectName: string,
  partialOrFull: Record<string, any>,
  overrideRoot?: string
): ProjectSettings {
  const projectDir = path.resolve(resolveProjectsRoot(overrideRoot), projectName);
  const existing = readProjectSettings(projectName, overrideRoot) || {};
  const merged = normalizeProjectSettings({ ...existing, ...partialOrFull });
  const settingsPath = path.join(projectDir, SETTINGS_FILENAME);
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(merged, null, 2), "utf-8");
  return merged;
}
