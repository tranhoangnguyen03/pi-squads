import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function getBundledCatalogDir() {
  return path.resolve(__dirname, '..', 'catalog');
}

export function getSquadsHome() {
  const override = process.env.PI_SQUADS_HOME?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.pi-squads');
}

export function canonicalizeWorkspace(cwd = process.cwd()) {
  const resolved = path.resolve(cwd);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function getWorkspaceKey(cwd = process.cwd()) {
  const canonical = canonicalizeWorkspace(cwd);
  const base = path.basename(canonical)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'workspace';
  const shortHash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 8);
  return `${base.slice(0, 40)}-${shortHash}`;
}

export function getWorkspaceDir(cwd = process.cwd()) {
  return path.join(getSquadsHome(), 'workspaces', getWorkspaceKey(cwd));
}

export function getSquadDir(cwd, squadName) {
  validateSlug(squadName, 'squad name');
  return path.join(getWorkspaceDir(cwd), squadName);
}

export function validateSlug(value, label = 'name') {
  if (typeof value !== 'string' || !SLUG_PATTERN.test(value)) {
    throw new Error(
      `Invalid ${label} "${value}". Use lowercase letters, digits, hyphens, or underscores (1–64 chars, starting with a letter or digit).`
    );
  }
  return value;
}
