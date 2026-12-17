import fs from 'node:fs';
import path from 'node:path';
import { resolveExpert } from './experts.mjs';
import { writeJsonAtomic } from './locks.mjs';
import {
  getBundledCatalogDir,
  getProjectFormationsDir,
  getSquadsHome,
  getWorkspaceDir,
  validateSlug,
} from './paths.mjs';

function getFormationSearchDirs(cwd, env = process.env) {
  return [
    { source: 'project', dir: getProjectFormationsDir(cwd, env) },
    { source: 'workspace', dir: path.join(getWorkspaceDir(cwd, env), 'formations') },
    { source: 'global', dir: path.join(getSquadsHome(env), 'formations') },
    { source: 'bundled', dir: path.join(getBundledCatalogDir(), 'formations') },
  ];
}

function loadFormationFile(filePath, source) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const name = String(raw.name || path.basename(filePath, '.json')).trim();
  if (!Array.isArray(raw.seats) || raw.seats.length === 0) {
    throw new Error(`Formation "${name}" (${filePath}) must define a non-empty "seats" array.`);
  }
  return {
    name,
    description: String(raw.description || '').trim(),
    seats: raw.seats.map((seat) => ({
      role: String(seat.role || seat.expert).trim(),
      expert: String(seat.expert).trim(),
      runtime: seat.runtime ? String(seat.runtime).trim().toLowerCase() : undefined,
      model: seat.model ? String(seat.model).trim() : undefined,
    })),
    source,
    filePath,
  };
}

export function listFormations(cwd = process.cwd(), { env = process.env } = {}) {
  const seen = new Map();
  for (const { source, dir } of getFormationSearchDirs(cwd, env)) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const formation = loadFormationFile(path.join(dir, entry.name), source);
      if (!seen.has(formation.name)) {
        seen.set(formation.name, formation);
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveFormation(cwd, name, { env = process.env } = {}) {
  validateSlug(name, 'formation name');
  for (const { source, dir } of getFormationSearchDirs(cwd, env)) {
    if (!fs.existsSync(dir)) continue;
    const directPath = path.join(dir, `${name}.json`);
    if (fs.existsSync(directPath)) {
      const loaded = loadFormationFile(directPath, source);
      if (loaded.name === name) return loaded;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const fullPath = path.join(dir, entry.name);
      if (fullPath === directPath) continue;
      try {
        const loaded = loadFormationFile(fullPath, source);
        if (loaded.name === name) return loaded;
      } catch {
        // Ignore unrelated invalid files while searching for another formation name
      }
    }
  }
  const available = listFormations(cwd, { env }).map((f) => f.name).join(', ');
  throw new Error(`Unknown formation "${name}". Available formations: ${available || '(none)'}`);
}

/**
 * Validate every seat in a formation against the effective specialist roster,
 * catching missing OR retired specialists before launch or in `doctor`.
 */
export function validateFormation(cwd, formation, { env = process.env } = {}) {
  const missingExperts = [];
  const retiredExperts = [];
  const issues = [];

  for (const seat of formation.seats || []) {
    try {
      const exp = resolveExpert(cwd, seat.expert, { allowRetired: true, env });
      if (exp.status === 'retired') {
        retiredExperts.push({ role: seat.role, expert: seat.expert });
        issues.push(`Preset "${formation.name}" seat "${seat.role}" references retired specialist "${seat.expert}".`);
      }
    } catch {
      missingExperts.push({ role: seat.role, expert: seat.expert });
      issues.push(`Preset "${formation.name}" seat "${seat.role}" references missing specialist "${seat.expert}".`);
    }
  }

  return {
    ok: issues.length === 0,
    missingExperts,
    retiredExperts,
    issues,
  };
}

/**
 * Save a custom Team Preset (pure list of role -> specialist ID + optional app/model;
 * never copied recipe prose so upgrading a specialist automatically upgrades every preset).
 */
export function createFormation({
  cwd = process.cwd(),
  name,
  description = '',
  seats = [],
  scope = 'global',
  overwrite = false,
  env = process.env,
}) {
  const cleanName = validateSlug(name, 'formation name');
  if (!Array.isArray(seats) || seats.length === 0) {
    throw new Error('Specify at least one seat (e.g. backend:backend-engineer) when creating a team preset.');
  }
  if (scope !== 'global' && scope !== 'project') {
    throw new Error(`Invalid formation scope "${scope}". Expected "global" or "project".`);
  }

  const normalizedSeats = [];
  const usedRoles = new Set();
  for (const s of seats) {
    const expertId = validateSlug(s.expert, 'expert id');
    // Must reference an existing active specialist!
    resolveExpert(cwd, expertId, { allowRetired: false, env });
    const role = validateSlug(s.role || expertId, 'role');
    if (usedRoles.has(role)) {
      throw new Error(`Duplicate role "${role}" in formation "${cleanName}".`);
    }
    usedRoles.add(role);
    const runtime = s.runtime ? String(s.runtime).trim().toLowerCase() : undefined;
    if (runtime && runtime !== 'pi' && runtime !== 'agy') {
      throw new Error(`Invalid runtime "${s.runtime}" for seat "${role}". Expected "pi" or "agy".`);
    }
    normalizedSeats.push({
      role,
      expert: expertId,
      ...(runtime ? { runtime } : {}),
      ...(s.model ? { model: String(s.model).trim() } : {}),
    });
  }

  const targetDir =
    scope === 'project'
      ? getProjectFormationsDir(cwd, env)
      : path.join(getSquadsHome(env), 'formations');
  const filePath = path.join(targetDir, `${cleanName}.json`);
  if (!overwrite && fs.existsSync(filePath)) {
    throw new Error(`Formation "${cleanName}" already exists at ${filePath}.`);
  }

  const payload = {
    name: cleanName,
    description: String(description || `Custom team preset (${normalizedSeats.length} seats)`).trim(),
    seats: normalizedSeats,
  };
  writeJsonAtomic(filePath, payload);
  return loadFormationFile(filePath, scope);
}

/**
 * Audit all formations across project, workspace, global, and bundled scopes for `pi-squads doctor`.
 */
export function auditFormations(cwd = process.cwd(), env = process.env) {
  const issues = [];
  const warnings = [];
  const seen = new Set();

  for (const { source, dir } of getFormationSearchDirs(cwd, env)) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const fullPath = path.join(dir, entry.name);
      try {
        const formation = loadFormationFile(fullPath, source);
        if (seen.has(formation.name)) continue;
        seen.add(formation.name);
        const check = validateFormation(cwd, formation, { env });
        if (!check.ok) {
          warnings.push(...check.issues);
        }
      } catch (err) {
        issues.push(`Broken formation file (${fullPath}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  return { ok: issues.length === 0, issues, warnings };
}
