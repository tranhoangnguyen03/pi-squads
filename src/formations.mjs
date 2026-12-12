import fs from 'node:fs';
import path from 'node:path';
import { getBundledCatalogDir, getSquadsHome, getWorkspaceDir, validateSlug } from './paths.mjs';

function getFormationSearchDirs(cwd) {
  return [
    { source: 'workspace', dir: path.join(getWorkspaceDir(cwd), 'formations') },
    { source: 'global', dir: path.join(getSquadsHome(), 'formations') },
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

export function listFormations(cwd = process.cwd()) {
  const seen = new Map();
  for (const { source, dir } of getFormationSearchDirs(cwd)) {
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

export function resolveFormation(cwd, name) {
  validateSlug(name, 'formation name');
  for (const { source, dir } of getFormationSearchDirs(cwd)) {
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
  const available = listFormations(cwd).map((f) => f.name).join(', ');
  throw new Error(`Unknown formation "${name}". Available formations: ${available || '(none)'}`);
}
