import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFileLock, writeJsonAtomic } from './locks.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

export function getPackageRoot() {
  return path.resolve(__dirname, '..');
}

export function getBundledCatalogDir() {
  return path.join(getPackageRoot(), 'catalog');
}

export function getSquadsHome(env = process.env) {
  const override = env.PI_SQUADS_HOME?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.pi-squads');
}

export function canonicalizeWorkspace(cwd = process.cwd()) {
  const resolved = path.resolve(cwd);
  try {
    return typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(resolved)
      : fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function normalizeHashInput(targetPath) {
  return process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
}

function buildKeyFromPath(canonicalPath, fallbackBase = 'workspace') {
  const base = path.basename(canonicalPath)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || fallbackBase;
  const shortHash = crypto.createHash('sha256').update(normalizeHashInput(canonicalPath)).digest('hex').slice(0, 8);
  return `${base.slice(0, 40)}-${shortHash}`;
}

/**
 * Checkout Identity: tied strictly to the exact working directory (so linked Git
 * worktrees keep their own squad folders, live seat bindings, and checkout evidence).
 */
export function getWorkspaceKey(cwd = process.cwd()) {
  const canonical = canonicalizeWorkspace(cwd);
  return buildKeyFromPath(canonical, 'workspace');
}

export function getWorkspaceDir(cwd = process.cwd(), env = process.env) {
  return path.join(getSquadsHome(env), 'workspaces', getWorkspaceKey(cwd));
}

export function getWorkspaceSquadsDir(cwd = process.cwd(), env = process.env) {
  return path.join(getWorkspaceDir(cwd, env), 'squads');
}

export function getSquadDir(cwd, squadName, env = process.env) {
  validateSlug(squadName, 'squad name');
  return path.join(getWorkspaceSquadsDir(cwd, env), squadName);
}

function runGitSync(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 2_500,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

export function getProjectLinksPath(env = process.env) {
  return path.join(getSquadsHome(env), 'project-links.json');
}

function readProjectLinks(env = process.env) {
  const filePath = getProjectLinksPath(env);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.links && typeof parsed.links === 'object'
      ? parsed.links
      : {};
  } catch {
    return {};
  }
}

/**
 * Project Identity (separate from Checkout Identity):
 * - For Git repos (including linked worktrees), anchors to the canonicalized
 *   `--git-common-dir` so sibling worktrees share Project Memory & overrides
 *   without merging unrelated clones by remote URL.
 * - For non-Git directories, falls back to the canonicalized folder path.
 * - Honors explicit one-step reconnect links (`project-links.json`) when a
 *   project folder is moved or renamed on disk (never redirecting live squad seats).
 */
export function resolveProjectIdentity(cwd = process.cwd(), env = process.env) {
  const checkout = canonicalizeWorkspace(cwd);
  const checkoutKey = getWorkspaceKey(checkout);

  let anchorKind = 'folder';
  let anchorPath = checkout;
  let displayName = path.basename(checkout) || 'project';
  let gitCommonDir = null;
  let gitTopLevel = null;

  const rawCommon = runGitSync(checkout, ['rev-parse', '--git-common-dir']);
  if (rawCommon) {
    const resolvedCommon = path.isAbsolute(rawCommon) ? rawCommon : path.resolve(checkout, rawCommon);
    gitCommonDir = canonicalizeWorkspace(resolvedCommon);
    const rawTop = runGitSync(checkout, ['rev-parse', '--show-toplevel']);
    gitTopLevel = rawTop ? canonicalizeWorkspace(rawTop) : checkout;
    anchorKind = 'git-common-dir';
    anchorPath = gitCommonDir;
    // Derive readable repo name from common dir parent (".git" -> repo folder) or bare repo basename
    const commonBase = path.basename(gitCommonDir);
    displayName = commonBase === '.git'
      ? path.basename(path.dirname(gitCommonDir)) || path.basename(gitTopLevel) || 'repo'
      : commonBase.replace(/\.git$/i, '') || 'repo';
  }

  const naturalAnchorKey = normalizeHashInput(anchorPath);
  const links = readProjectLinks(env);
  const reconnectedKey = typeof links[naturalAnchorKey] === 'string' && links[naturalAnchorKey].trim()
    ? links[naturalAnchorKey].trim()
    : null;

  const naturalKey = (() => {
    const slug = displayName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project';
    const shortHash = crypto.createHash('sha256').update(naturalAnchorKey).digest('hex').slice(0, 8);
    return `${slug.slice(0, 40)}-${shortHash}`;
  })();

  const projectKey = reconnectedKey || naturalKey;

  return {
    projectKey,
    naturalKey,
    reconnected: Boolean(reconnectedKey && reconnectedKey !== naturalKey),
    displayName,
    anchorKind,
    anchorPath,
    checkout,
    checkoutKey,
    gitCommonDir,
    gitTopLevel,
  };
}

export function getProjectDir(cwd = process.cwd(), env = process.env) {
  const id = resolveProjectIdentity(cwd, env);
  return path.join(getSquadsHome(env), 'projects', id.projectKey);
}

export function getProjectMemoryDir(cwd = process.cwd(), env = process.env) {
  return path.join(getProjectDir(cwd, env), 'memory');
}

export function getProjectOverridesDir(cwd = process.cwd(), env = process.env) {
  return path.join(getProjectDir(cwd, env), 'overrides');
}

export function getProjectFormationsDir(cwd = process.cwd(), env = process.env) {
  return path.join(getProjectDir(cwd, env), 'formations');
}

export function getHousePlaybookPath(env = process.env) {
  return path.join(getSquadsHome(env), 'house-playbook.md');
}

export function getGuidesDir(env = process.env) {
  return path.join(getSquadsHome(env), 'guides');
}

export function reconnectProjectMemory({ cwd = process.cwd(), targetProjectKey, env = process.env }) {
  const cleanTarget = String(targetProjectKey || '').trim();
  if (!cleanTarget || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(cleanTarget)) {
    throw new Error(`Invalid target project key "${targetProjectKey}".`);
  }
  const projectsRoot = path.join(getSquadsHome(env), 'projects');
  const targetDir = path.join(projectsRoot, cleanTarget);
  if (!fs.existsSync(targetDir)) {
    throw new Error(
      `Project memory "${cleanTarget}" was not found under ${projectsRoot}. Run "pi-squads memory projects" to list saved project memories.`
    );
  }
  const identity = resolveProjectIdentity(cwd, env);
  const lockDir = path.join(getSquadsHome(env), '.locks', 'project-links');
  return withFileLock(lockDir, () => {
    const linksPath = getProjectLinksPath(env);
    const existing = readProjectLinks(env);
    const anchorKey = normalizeHashInput(identity.anchorPath);
    const nextLinks = { ...existing, [anchorKey]: cleanTarget };
    writeJsonAtomic(linksPath, {
      schema: 1,
      updatedAt: new Date().toISOString(),
      links: nextLinks,
    });
    return {
      reconnected: true,
      previousProjectKey: identity.projectKey,
      projectKey: cleanTarget,
      anchorKind: identity.anchorKind,
      anchorPath: identity.anchorPath,
      checkout: identity.checkout,
      note: 'Project memory reconnected. Existing live squads and checkout directories were not moved or redirected.',
    };
  });
}

/**
 * Capture exact checkout & Git revision evidence at the moment of a Checkpoint or Finish,
 * including whether uncommitted changes exist (since a commit hash alone cannot reproduce them).
 */
export function captureCheckoutEvidence(cwd = process.cwd()) {
  const checkout = canonicalizeWorkspace(cwd);
  const capturedAt = new Date().toISOString();
  const insideTree = runGitSync(checkout, ['rev-parse', '--is-inside-work-tree']);
  const isGit = insideTree === 'true';
  if (!isGit) {
    return {
      checkout,
      checkoutKey: getWorkspaceKey(checkout),
      isGit: false,
      branch: null,
      commit: null,
      dirty: null,
      capturedAt,
    };
  }
  const branch =
    runGitSync(checkout, ['symbolic-ref', '--short', 'HEAD']) ||
    runGitSync(checkout, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const commit = runGitSync(checkout, ['rev-parse', '--short', 'HEAD']);
  const porcelain = runGitSync(checkout, ['status', '--porcelain']);
  const dirty = porcelain !== null ? porcelain.length > 0 : null;
  return {
    checkout,
    checkoutKey: getWorkspaceKey(checkout),
    isGit: true,
    branch: branch || null,
    commit: commit || null,
    dirty,
    capturedAt,
  };
}

export function validateSlug(value, label = 'name') {
  if (typeof value !== 'string' || !SLUG_PATTERN.test(value)) {
    throw new Error(
      `Invalid ${label} "${value}". Use lowercase letters, digits, hyphens, or underscores (1–64 chars, starting with a letter or digit).`
    );
  }
  if (WINDOWS_RESERVED_NAMES.has(value)) {
    throw new Error(`Invalid ${label} "${value}". Reserved Windows device names are not allowed.`);
  }
  return value;
}
