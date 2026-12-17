import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './locks.mjs';
import {
  getBundledCatalogDir,
  getGuidesDir,
  getProjectOverridesDir,
  getSquadsHome,
  getWorkspaceDir,
  resolveProjectIdentity,
  validateSlug,
} from './paths.mjs';

export const EXPERT_SECTION_KEYS = ['quality', 'limits', 'handback', 'fieldTips', 'guides'];
export const MAX_FIELD_TIPS = 5;
export const OVERSIZED_EXPERT_CHARS = 6000;

export const EXPERT_SECTION_HEADINGS = {
  quality: 'How I Judge Quality',
  limits: 'Limits & Escalate When',
  handback: 'What I Hand Back',
  fieldTips: 'Approved Field Tips',
  guides: 'On-Demand Deeper Guides',
};

const HEADING_TO_KEY = new Map([
  ['how i judge quality', 'quality'],
  ['quality', 'quality'],
  ['limits & escalate when', 'limits'],
  ['limits and escalate when', 'limits'],
  ['limits', 'limits'],
  ['what i hand back', 'handback'],
  ['handback', 'handback'],
  ['approved field tips', 'fieldTips'],
  ['field tips', 'fieldTips'],
  ['on-demand deeper guides', 'guides'],
  ['deeper guides', 'guides'],
  ['guides', 'guides'],
]);

export function parseFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: {}, body: normalized.trim() };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  const endAlt = endIdx === -1 && normalized.endsWith('\n---') ? normalized.length - 4 : endIdx;
  if (endAlt === -1) {
    return { data: {}, body: normalized.trim() };
  }

  const rawMeta = normalized.slice(4, endAlt);
  const body = normalized.slice(endAlt + 5).trim();
  const data = {};
  let currentListKey = null;

  for (const rawLine of rawMeta.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (currentListKey && /^\s*-\s+/.test(rawLine)) {
      const item = unquote(rawLine.replace(/^\s*-\s+/, '').trim());
      data[currentListKey].push(item);
      continue;
    }

    const colonIdx = rawLine.indexOf(':');
    if (colonIdx === -1) continue;
    const key = rawLine.slice(0, colonIdx).trim();
    const rest = rawLine.slice(colonIdx + 1).trim();

    if (rest === '') {
      data[key] = [];
      currentListKey = key;
    } else if (rest === '[]') {
      data[key] = [];
      currentListKey = null;
    } else {
      data[key] = unquote(rest);
      currentListKey = null;
    }
  }

  return { data, body };
}

function unquote(value) {
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fall back to stripping outer quotes for non-JSON quoted scalars
    }
    return value.slice(1, -1);
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  return value;
}

export function parseSpecialistSections(body) {
  const normalized = String(body || '').replace(/\r\n/g, '\n').trim();
  const sections = {
    quality: [],
    limits: [],
    handback: [],
    fieldTips: [],
    guides: [],
  };
  const introLines = [];
  const extraSections = [];
  let currentKey = null;
  let currentExtra = null;
  let hasStructuredHeadings = false;

  for (const rawLine of normalized.split('\n')) {
    const hMatch = /^##\s+(.+)$/.exec(rawLine.trim());
    if (hMatch) {
      const heading = hMatch[1].trim();
      const mapped = HEADING_TO_KEY.get(heading.toLowerCase());
      if (mapped) {
        hasStructuredHeadings = true;
        currentKey = mapped;
        currentExtra = null;
      } else {
        currentKey = null;
        currentExtra = { heading, lines: [] };
        extraSections.push(currentExtra);
      }
      continue;
    }

    if (currentKey) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const item = trimmed.replace(/^[-*]\s+/, '').trim();
      if (!item || /^_none\b/i.test(item)) continue;
      sections[currentKey].push(item);
    } else if (currentExtra) {
      currentExtra.lines.push(rawLine);
    } else {
      introLines.push(rawLine);
    }
  }

  return {
    hasStructuredHeadings,
    intro: introLines.join('\n').trim(),
    sections,
    extraSections,
  };
}

export function renderSpecialistBody({ intro = '', sections = {}, extraSections = [] }) {
  const blocks = [];
  if (intro && intro.trim()) {
    blocks.push(intro.trim());
  }
  for (const key of EXPERT_SECTION_KEYS) {
    const items = Array.isArray(sections[key]) ? sections[key].map((x) => String(x).trim()).filter(Boolean) : [];
    if (items.length === 0) continue;
    blocks.push(`## ${EXPERT_SECTION_HEADINGS[key]}\n${items.map((item) => `- ${item}`).join('\n')}`);
  }
  for (const extra of extraSections || []) {
    const content = (extra.lines || []).join('\n').trim();
    if (content) {
      blocks.push(`## ${extra.heading}\n${content}`);
    }
  }
  return blocks.join('\n\n').trim();
}

function loadExpertFile(filePath, source) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const { data, body } = parseFrontmatter(raw);
  const fallbackId = path.basename(filePath, '.md');
  const id = String(data.id || fallbackId).trim();
  const runtime = String(data.runtime || data.app || 'pi').trim().toLowerCase();
  if (runtime !== 'pi' && runtime !== 'agy') {
    throw new Error(`Expert "${id}" (${filePath}) has unsupported runtime "${runtime}". Expected "pi" or "agy".`);
  }
  const status = String(data.status || 'active').trim().toLowerCase();
  if (status !== 'active' && status !== 'retired') {
    throw new Error(`Expert "${id}" (${filePath}) has unsupported status "${status}". Expected "active" or "retired".`);
  }
  const parsedSections = parseSpecialistSections(body);
  const model = data.model ? String(data.model).trim() : undefined;
  return {
    id,
    title: String(data.title || data.name || id).trim(),
    group: String(data.group || 'general').trim().toLowerCase(),
    status,
    summary: String(data.summary || '').trim(),
    pickMe: String(data.pickMe || data.pick_me || data.summary || '').trim(),
    runtime,
    ...(model ? { model } : {}),
    modelDefinedForRuntime: model ? runtime : undefined,
    refs: Array.isArray(data.refs) ? data.refs.map(String) : [],
    body,
    intro: parsedSections.intro,
    sections: parsedSections.sections,
    extraSections: parsedSections.extraSections,
    hasStructuredHeadings: parsedSections.hasStructuredHeadings,
    charCount: raw.length,
    source,
    filePath,
  };
}

function getExpertSearchDirs(cwd, env = process.env) {
  return [
    { source: 'workspace', dir: path.join(getWorkspaceDir(cwd, env), 'experts') },
    { source: 'global', dir: path.join(getSquadsHome(env), 'experts') },
    { source: 'bundled', dir: path.join(getBundledCatalogDir(), 'experts') },
  ];
}

export function validateProjectOverrideData(raw, filePath = '(inline)') {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: [`Project override (${filePath}) must be a JSON object.`] };
  }
  if (raw.runtime !== undefined && raw.runtime !== null && raw.runtime !== '') {
    const rt = String(raw.runtime).trim().toLowerCase();
    if (rt !== 'pi' && rt !== 'agy') {
      errors.push(`Project override (${filePath}) has invalid runtime "${raw.runtime}". Expected "pi" or "agy".`);
    }
  }
  if (raw.status !== undefined && raw.status !== null && raw.status !== '') {
    const st = String(raw.status).trim().toLowerCase();
    if (st !== 'active' && st !== 'retired') {
      errors.push(`Project override (${filePath}) has invalid status "${raw.status}". Expected "active" or "retired".`);
    }
  }
  if (raw.sections !== undefined) {
    if (!raw.sections || typeof raw.sections !== 'object' || Array.isArray(raw.sections)) {
      errors.push(`Project override (${filePath}) "sections" must be an object keyed by ${EXPERT_SECTION_KEYS.join(', ')}.`);
    } else {
      for (const [key, spec] of Object.entries(raw.sections)) {
        if (!EXPERT_SECTION_KEYS.includes(key)) {
          errors.push(
            `Project override (${filePath}) has unknown section key "${key}". Valid keys: ${EXPERT_SECTION_KEYS.join(', ')}.`
          );
          continue;
        }
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
          errors.push(`Project override (${filePath}) section "${key}" must be an object { action, items }.`);
          continue;
        }
        if (spec.action !== 'add' && spec.action !== 'replace') {
          errors.push(
            `Project override (${filePath}) section "${key}" has invalid action "${spec.action}". Expected "add" or "replace".`
          );
        }
        if (!Array.isArray(spec.items)) {
          errors.push(`Project override (${filePath}) section "${key}" must include an "items" array.`);
        } else if (spec.items.some((item) => typeof item !== 'string')) {
          errors.push(`Project override (${filePath}) section "${key}" "items" must contain only strings.`);
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

export function loadProjectOverride(cwd, expertId, env = process.env, precomputedDir = null) {
  const dir = precomputedDir || getProjectOverridesDir(cwd, env);
  const filePath = path.join(dir, `${expertId}.json`);
  if (!fs.existsSync(filePath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`Malformed JSON in project override "${filePath}": ${err instanceof Error ? err.message : String(err)}`);
  }
  const check = validateProjectOverrideData(parsed, filePath);
  if (!check.valid) {
    throw new Error(check.errors.join(' '));
  }
  return { data: parsed, filePath };
}

/**
 * Merge a base specialist + optional structured partial Project Override ONCE into
 * one effective specialist. Empty `replace` (`items: []`) removes inherited text completely.
 */
export function applyProjectOverride(base, override) {
  if (!override) {
    return {
      ...base,
      overrideApplied: false,
      overridePath: null,
      effectiveSource: base.source,
    };
  }

  const ov = override.data;
  const mergedSections = {};
  for (const key of EXPERT_SECTION_KEYS) {
    mergedSections[key] = [...(base.sections?.[key] || [])];
  }

  let sectionsModified = false;
  if (ov.sections) {
    for (const [key, spec] of Object.entries(ov.sections)) {
      const cleanItems = spec.items.map((x) => String(x).trim()).filter(Boolean);
      if (spec.action === 'replace') {
        mergedSections[key] = cleanItems;
      } else if (spec.action === 'add') {
        mergedSections[key] = [...mergedSections[key], ...cleanItems];
      }
      sectionsModified = true;
    }
  }

  const overrideRuntime = ov.runtime ? String(ov.runtime).trim().toLowerCase() : undefined;
  const effectiveRuntime = overrideRuntime || base.runtime;
  const overrideModel = ov.model !== undefined && ov.model !== null && String(ov.model).trim() !== ''
    ? String(ov.model).trim()
    : undefined;
  const effectiveModel = overrideModel ?? base.model;
  const modelDefinedForRuntime = overrideModel
    ? (ov.modelDefinedForRuntime || effectiveRuntime)
    : base.modelDefinedForRuntime || (base.model ? base.runtime : undefined);

  const effectiveStatus = ov.status ? String(ov.status).trim().toLowerCase() : base.status;
  const mergedRefs = Array.isArray(ov.refs) ? [...new Set([...(base.refs || []), ...ov.refs.map(String)])] : [...(base.refs || [])];
  const mergedBody =
    sectionsModified || base.hasStructuredHeadings
      ? renderSpecialistBody({
          intro: base.intro,
          sections: mergedSections,
          extraSections: base.extraSections,
        })
      : base.body;

  return {
    ...base,
    status: effectiveStatus,
    runtime: effectiveRuntime,
    ...(effectiveModel ? { model: effectiveModel } : {}),
    modelDefinedForRuntime,
    refs: mergedRefs,
    sections: mergedSections,
    body: mergedBody,
    overrideApplied: true,
    overridePath: override.filePath,
    overrideRuntime,
    overrideModel,
    effectiveSource: `${base.source}+project-override`,
  };
}

/**
 * Resolve a deeper guide reference (slug like "api-checklist", filename, or path)
 * to a real readable file on disk so launch can copy it into `<squadDir>/guides/`.
 */
export function resolveGuideFile(rawRef, cwd = process.cwd(), env = process.env) {
  const ref = String(rawRef || '').trim();
  if (!ref) return null;
  // Extract path/slug from "trigger -> slug-or-path" lines if present
  const arrowParts = ref.split(/->|→/);
  const candidate = (arrowParts.length > 1 ? arrowParts[arrowParts.length - 1] : ref)
    .replace(/^[`'"(\s]+|[`'")\s]+$/g, '')
    .trim();
  if (!candidate) return null;

  const candidates = [];
  if (path.isAbsolute(candidate)) {
    candidates.push(candidate);
  } else {
    const withMd = candidate.endsWith('.md') ? candidate : `${candidate}.md`;
    candidates.push(path.join(getGuidesDir(env), withMd));
    candidates.push(path.join(getGuidesDir(env), candidate));
    candidates.push(path.join(getBundledCatalogDir(), 'guides', withMd));
    candidates.push(path.join(getBundledCatalogDir(), 'guides', candidate));
    candidates.push(path.resolve(cwd, candidate));
  }

  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      return {
        label: arrowParts.length > 1 ? arrowParts[0].trim() : path.basename(p, '.md'),
        sourcePath: p,
        fileName: path.basename(p),
      };
    }
  }
  return null;
}

function collectBaseExperts(cwd, env = process.env) {
  const seen = new Map();
  for (const { source, dir } of getExpertSearchDirs(cwd, env)) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const expert = loadExpertFile(path.join(dir, entry.name), source);
      // Higher layer wins EVEN IF status === 'retired' (suppresses bundled fallback!)
      if (!seen.has(expert.id)) {
        seen.set(expert.id, expert);
      }
    }
  }
  return seen;
}

export function listExperts(cwd = process.cwd(), { includeRetired = false, env = process.env } = {}) {
  const seen = collectBaseExperts(cwd, env);
  const overridesDir = getProjectOverridesDir(cwd, env);
  const hasOverridesDir = fs.existsSync(overridesDir);
  const resolved = [];
  for (const base of seen.values()) {
    const override = hasOverridesDir ? loadProjectOverride(cwd, base.id, env, overridesDir) : null;
    const merged = applyProjectOverride(base, override);
    if (!includeRetired && merged.status === 'retired') continue;
    resolved.push(merged);
  }
  return resolved.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Progressive selection index: returns ONLY compact `{ id, name, pickMe }`
 * for active specialists so Main chooses fast and accurately even at 30+ specialists.
 */
export function listExpertSelectionIndex(cwd = process.cwd(), { env = process.env } = {}) {
  return listExperts(cwd, { includeRetired: false, env }).map((e) => ({
    id: e.id,
    name: e.title,
    pickMe: e.pickMe,
  }));
}

/**
 * Resolve the raw UNMERGED base specialist (without applying Project Overrides).
 * Used by global/workspace mutations (`retireExpert`, `restoreExpert`, global `addExpertTip`)
 * so project-only overrides can NEVER leak into global specialist files.
 */
export function resolveBaseExpert(cwd, id, { includeWorkspace = true, env = process.env } = {}) {
  validateSlug(id, 'expert id');
  const searchDirs = getExpertSearchDirs(cwd, env).filter((d) => includeWorkspace || d.source !== 'workspace');
  for (const { source, dir } of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    const directPath = path.join(dir, `${id}.md`);
    if (fs.existsSync(directPath)) {
      const loaded = loadExpertFile(directPath, source);
      if (loaded.id === id) return loaded;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const fullPath = path.join(dir, entry.name);
      if (fullPath === directPath) continue;
      try {
        const loaded = loadExpertFile(fullPath, source);
        if (loaded.id === id) return loaded;
      } catch {
        // Ignore unrelated invalid files while searching for another expert id
      }
    }
  }
  return null;
}

export function resolveExpert(cwd, id, { allowRetired = false, env = process.env } = {}) {
  const base = resolveBaseExpert(cwd, id, { includeWorkspace: true, env });

  if (!base) {
    const available = listExperts(cwd, { env }).map((e) => e.id).join(', ');
    throw new Error(`Unknown expert "${id}". Available experts: ${available || '(none)'}`);
  }

  const override = loadProjectOverride(cwd, base.id, env);
  const merged = applyProjectOverride(base, override);
  if (merged.status === 'retired' && !allowRetired) {
    throw new Error(
      `Expert "${id}" is retired (source: ${merged.effectiveSource}). Restore it with "pi-squads restore-expert ${id}" or pick an active expert.`
    );
  }
  return merged;
}

export function createExpert({
  cwd = process.cwd(),
  id,
  title,
  group = 'general',
  runtime = 'pi',
  summary = '',
  pickMe = '',
  body = '',
  scope = 'global',
  env = process.env,
} = {}) {
  const cleanId = validateSlug(id, 'expert id');
  const cleanRuntime = String(runtime || 'pi').trim().toLowerCase();
  if (cleanRuntime !== 'pi' && cleanRuntime !== 'agy') {
    throw new Error(`Unsupported runtime "${runtime}". Expected "pi" or "agy".`);
  }
  const cleanTitle = String(title || cleanId).trim();
  const cleanGroup = validateSlug(String(group || 'general').trim().toLowerCase(), 'group');
  const cleanSummary = String(summary || '').trim();
  const cleanPickMe = String(pickMe || cleanSummary || `Pick for ${cleanTitle} tasks.`).trim();
  const cleanBody =
    String(body || '').trim() ||
    [
      `Own ${cleanTitle} responsibilities in this workspace.`,
      '',
      '## How I Judge Quality',
      '- Inspect existing files before proposing changes; keep solutions simple and coherent.',
      '- Verify concrete outputs and edge cases rather than guessing.',
      '',
      '## Limits & Escalate When',
      '- Ask Main before expanding scope or altering shared contracts.',
      '',
      '## What I Hand Back',
      '- Clear verdict, exact file references, verification evidence, and open uncertainty.',
      '',
      '## Approved Field Tips',
      '- _None yet._',
      '',
      '## On-Demand Deeper Guides',
      '- _None linked._',
    ].join('\n');

  const targetDir =
    scope === 'workspace'
      ? path.join(getWorkspaceDir(cwd, env), 'experts')
      : path.join(getSquadsHome(env), 'experts');
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(targetDir, `${cleanId}.md`);
  if (fs.existsSync(filePath)) {
    throw new Error(`Expert "${cleanId}" already exists at ${filePath}.`);
  }

  const frontmatter = [
    '---',
    `id: ${cleanId}`,
    `title: ${JSON.stringify(cleanTitle)}`,
    `group: ${cleanGroup}`,
    'status: active',
    `runtime: ${cleanRuntime}`,
    ...(cleanSummary ? [`summary: ${JSON.stringify(cleanSummary)}`] : []),
    `pickMe: ${JSON.stringify(cleanPickMe)}`,
    'model: ""',
    'refs: []',
    '---',
    '',
    cleanBody,
    '',
  ].join('\n');

  try {
    fs.writeFileSync(filePath, frontmatter, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err?.code === 'EEXIST') {
      throw new Error(`Expert "${cleanId}" already exists at ${filePath}.`);
    }
    throw err;
  }
  return loadExpertFile(filePath, scope === 'workspace' ? 'workspace' : 'global');
}

function writeExpertMarkdownFile(filePath, expert) {
  const frontmatter = [
    '---',
    `id: ${expert.id}`,
    `title: ${JSON.stringify(expert.title)}`,
    `group: ${expert.group || 'general'}`,
    `status: ${expert.status || 'active'}`,
    `runtime: ${expert.runtime}`,
    ...(expert.summary ? [`summary: ${JSON.stringify(expert.summary)}`] : []),
    ...(expert.pickMe ? [`pickMe: ${JSON.stringify(expert.pickMe)}`] : []),
    ...(expert.retiredReason ? [`retiredReason: ${JSON.stringify(expert.retiredReason)}`] : []),
    `model: ${JSON.stringify(expert.model || '')}`,
    ...(expert.refs?.length ? ['refs:', ...expert.refs.map((r) => `  - ${JSON.stringify(r)}`)] : ['refs: []']),
    '---',
    '',
    expert.body || '',
    '',
  ].join('\n');
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, frontmatter, { encoding: 'utf8', mode: 0o600 });
}

/**
 * Retire an expert at its winning base layer (workspace file if workspace-defined,
 * otherwise global tombstone so bundled starter fallback is suppressed).
 * Reads ONLY the unmerged base recipe so Project Overrides never leak into global storage!
 */
export function retireExpert({ cwd = process.cwd(), id, reason = '', env = process.env }) {
  const cleanId = validateSlug(id, 'expert id');
  const base = resolveBaseExpert(cwd, cleanId, { includeWorkspace: true, env });
  if (!base) {
    throw new Error(`Unknown expert "${cleanId}".`);
  }
  const targetPath =
    base.source === 'workspace' ? base.filePath : path.join(getSquadsHome(env), 'experts', `${cleanId}.md`);
  const targetSource = base.source === 'workspace' ? 'workspace' : 'global';
  writeExpertMarkdownFile(targetPath, {
    ...base,
    status: 'retired',
    ...(reason ? { retiredReason: String(reason).trim() } : {}),
  });
  return loadExpertFile(targetPath, targetSource);
}

export function restoreExpert({ cwd = process.cwd(), id, env = process.env }) {
  const cleanId = validateSlug(id, 'expert id');
  const base = resolveBaseExpert(cwd, cleanId, { includeWorkspace: true, env });
  if (!base) {
    throw new Error(`Unknown expert "${cleanId}".`);
  }
  if (base.source === 'bundled') {
    return resolveExpert(cwd, cleanId, { env });
  }
  const restored = { ...base, status: 'active' };
  delete restored.retiredReason;
  writeExpertMarkdownFile(base.filePath, restored);
  return resolveExpert(cwd, cleanId, { env });
}

/**
 * Create or update a structured partial Project Override under
 * `~/.pi-squads/projects/<projectKey>/overrides/<expertId>.json` (shared across linked Git worktrees).
 * - `action: "add"` appends to any existing override items (preserving prior mode), never silently dropping them!
 * - `action: "replace"` replaces the whole section (empty `items: []` clears inherited text completely).
 */
export function upsertProjectOverride({
  cwd = process.cwd(),
  expertId,
  section,
  action,
  items = [],
  runtime,
  model,
  status,
  env = process.env,
}) {
  const cleanId = validateSlug(expertId, 'expert id');
  const base = resolveBaseExpert(cwd, cleanId, { includeWorkspace: true, env });
  if (!base) {
    throw new Error(`Unknown expert "${cleanId}".`);
  }

  const project = resolveProjectIdentity(cwd, env);
  const dir = getProjectOverridesDir(cwd, env);
  const filePath = path.join(dir, `${cleanId}.json`);
  let current = { expert: cleanId, sections: {} };
  if (fs.existsSync(filePath)) {
    current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!current.sections || typeof current.sections !== 'object') current.sections = {};
  }

  if (section) {
    if (!EXPERT_SECTION_KEYS.includes(section)) {
      throw new Error(`Unknown section key "${section}". Valid keys: ${EXPERT_SECTION_KEYS.join(', ')}.`);
    }
    if (action !== 'add' && action !== 'replace') {
      throw new Error(`Invalid override action "${action}". Expected "add" or "replace".`);
    }
    if (!Array.isArray(items) || items.some((x) => typeof x !== 'string')) {
      throw new Error(`Override items for section "${section}" must be an array of strings.`);
    }
    const cleanNewItems = items.map((x) => x.trim()).filter(Boolean);
    if (action === 'add' && current.sections[section] && Array.isArray(current.sections[section].items)) {
      const mergedItems = [...current.sections[section].items, ...cleanNewItems];
      if (section === 'fieldTips' && mergedItems.length > MAX_FIELD_TIPS) {
        throw new Error(
          `Project override fieldTips for "${cleanId}" would reach ${mergedItems.length}/${MAX_FIELD_TIPS} tips. Merge or replace older tips instead of exceeding the cap.`
        );
      }
      current.sections[section] = {
        action: current.sections[section].action === 'replace' ? 'replace' : 'add',
        items: mergedItems,
      };
    } else {
      if (section === 'fieldTips' && cleanNewItems.length > MAX_FIELD_TIPS) {
        throw new Error(
          `Project override fieldTips for "${cleanId}" has ${cleanNewItems.length}/${MAX_FIELD_TIPS} tips. Keep at most ${MAX_FIELD_TIPS} active tips per scope.`
        );
      }
      current.sections[section] = {
        action,
        items: cleanNewItems,
      };
    }
  }
  const previousRuntime = current.runtime || base.runtime;
  if (runtime !== undefined && runtime !== null && runtime !== '') {
    const cleanRt = String(runtime).trim().toLowerCase();
    if (cleanRt !== 'pi' && cleanRt !== 'agy') {
      throw new Error(`Invalid runtime "${runtime}". Expected "pi" or "agy".`);
    }
    // If runtime switches without a replacement model, clear any stale model defined for the old runtime!
    if (current.model && (model === undefined || model === null) && (current.modelDefinedForRuntime || previousRuntime) !== cleanRt) {
      delete current.model;
      delete current.modelDefinedForRuntime;
    }
    current.runtime = cleanRt;
  }
  if (model !== undefined) {
    if (model === '') {
      delete current.model;
      delete current.modelDefinedForRuntime;
    } else {
      current.model = String(model).trim();
      current.modelDefinedForRuntime = current.runtime || base.runtime;
    }
  }
  if (status !== undefined && status !== null && status !== '') {
    const cleanSt = String(status).trim().toLowerCase();
    if (cleanSt !== 'active' && cleanSt !== 'retired') {
      throw new Error(`Invalid status "${status}". Expected "active" or "retired".`);
    }
    current.status = cleanSt;
  }

  current.updatedAt = new Date().toISOString();
  const check = validateProjectOverrideData(current, filePath);
  if (!check.valid) {
    throw new Error(check.errors.join(' '));
  }
  writeJsonAtomic(filePath, current);
  const resolved = resolveExpert(cwd, cleanId, { allowRetired: true, env });
  return { projectKey: project.projectKey, filePath, override: current, expert: resolved };
}

/**
 * Add an approved field tip to a specialist (defaults to Project Override; Global requires explicit scope='global').
 * Enforces the ~5 active tips cap PER SCOPE — never silently evicts an existing tip, and never leaks project overrides into global files!
 */
export function addExpertTip({ cwd = process.cwd(), expertId, tip, scope = 'project', env = process.env }) {
  const cleanId = validateSlug(expertId, 'expert id');
  const cleanTip = String(tip || '').trim();
  if (!cleanTip) throw new Error('Tip text cannot be empty.');
  if (scope !== 'project' && scope !== 'global') {
    throw new Error(`Invalid tip scope "${scope}". Expected "project" or "global".`);
  }

  // Ensure active specialist exists
  resolveExpert(cwd, cleanId, { env });

  if (scope === 'project') {
    const dir = getProjectOverridesDir(cwd, env);
    const filePath = path.join(dir, `${cleanId}.json`);
    const current = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : { expert: cleanId, sections: {} };
    const existingOvTips = Array.isArray(current.sections?.fieldTips?.items) ? current.sections.fieldTips.items : [];
    if (existingOvTips.length >= MAX_FIELD_TIPS) {
      return {
        added: false,
        atCap: true,
        cap: MAX_FIELD_TIPS,
        scope: 'project',
        existingTips: existingOvTips,
        message: `Project override for "${cleanId}" already has ${existingOvTips.length}/${MAX_FIELD_TIPS} active field tips. Ask the Captain to merge two tips, fold one into core quality checks, or replace/retire an older tip (never silently evicting).`,
      };
    }
    const res = upsertProjectOverride({
      cwd,
      expertId: cleanId,
      section: 'fieldTips',
      action: 'add',
      items: [cleanTip],
      env,
    });
    return { added: true, atCap: false, cap: MAX_FIELD_TIPS, scope: 'project', ...res };
  }

  // Global specialist tip: ALWAYS read strictly from UNMERGED global or bundled starter (zero project override bleed!)
  const baseGlobal = resolveBaseExpert(cwd, cleanId, { includeWorkspace: false, env });
  if (!baseGlobal) {
    throw new Error(`Global or bundled specialist "${cleanId}" was not found. Use --scope project for workspace-only specialists.`);
  }
  const globalPath = path.join(getSquadsHome(env), 'experts', `${cleanId}.md`);
  const currentTips = [...(baseGlobal.sections?.fieldTips || [])];
  if (currentTips.length >= MAX_FIELD_TIPS) {
    return {
      added: false,
      atCap: true,
      cap: MAX_FIELD_TIPS,
      scope: 'global',
      existingTips: currentTips,
      message: `Global specialist "${cleanId}" already has ${currentTips.length}/${MAX_FIELD_TIPS} active field tips. Ask the Captain to merge, fold into core quality checks, or replace an older tip.`,
    };
  }
  const nextSections = { ...baseGlobal.sections, fieldTips: [...currentTips, cleanTip] };
  const nextBody = renderSpecialistBody({
    intro: baseGlobal.intro,
    sections: nextSections,
    extraSections: baseGlobal.extraSections,
  });
  writeExpertMarkdownFile(globalPath, { ...baseGlobal, body: nextBody });
  return {
    added: true,
    atCap: false,
    cap: MAX_FIELD_TIPS,
    scope: 'global',
    filePath: globalPath,
    expert: resolveExpert(cwd, cleanId, { env }),
  };
}

/**
 * Audit specialist files and Project Overrides for `pi-squads doctor`.
 */
export function auditExpertsAndOverrides(cwd = process.cwd(), env = process.env) {
  const issues = [];
  const warnings = [];

  for (const { source, dir } of getExpertSearchDirs(cwd, env)) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const fullPath = path.join(dir, entry.name);
      try {
        const exp = loadExpertFile(fullPath, source);
        if (exp.charCount > OVERSIZED_EXPERT_CHARS) {
          warnings.push(
            `Expert "${exp.id}" (${source}: ${fullPath}) is oversized (${exp.charCount} chars > ${OVERSIZED_EXPERT_CHARS}). Move reference details into an on-demand deeper guide.`
          );
        }
        if ((exp.sections?.fieldTips?.length || 0) > MAX_FIELD_TIPS) {
          warnings.push(
            `Expert "${exp.id}" (${source}) has ${exp.sections.fieldTips.length} field tips (recommended cap: ${MAX_FIELD_TIPS}). Consider folding older tips into core quality checks.`
          );
        }
      } catch (err) {
        issues.push(`Broken expert file (${fullPath}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const overridesDir = getProjectOverridesDir(cwd, env);
  if (fs.existsSync(overridesDir)) {
    for (const entry of fs.readdirSync(overridesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const fullPath = path.join(overridesDir, entry.name);
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const check = validateProjectOverrideData(parsed, fullPath);
        if (!check.valid) {
          issues.push(...check.errors);
        } else if ((parsed.sections?.fieldTips?.items?.length || 0) > MAX_FIELD_TIPS) {
          warnings.push(
            `Project override (${fullPath}) has ${parsed.sections.fieldTips.items.length} field tips (cap: ${MAX_FIELD_TIPS}). Merge or replace older tips.`
          );
        }
      } catch (err) {
        issues.push(`Malformed project override (${fullPath}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  return { ok: issues.length === 0, issues, warnings };
}
