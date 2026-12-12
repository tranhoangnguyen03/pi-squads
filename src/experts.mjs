import fs from 'node:fs';
import path from 'node:path';
import { getBundledCatalogDir, getSquadsHome, getWorkspaceDir, validateSlug } from './paths.mjs';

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

function loadExpertFile(filePath, source) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const { data, body } = parseFrontmatter(raw);
  const fallbackId = path.basename(filePath, '.md');
  const id = String(data.id || fallbackId).trim();
  const runtime = String(data.runtime || 'pi').trim().toLowerCase();
  if (runtime !== 'pi' && runtime !== 'agy') {
    throw new Error(`Expert "${id}" (${filePath}) has unsupported runtime "${runtime}". Expected "pi" or "agy".`);
  }
  return {
    id,
    title: String(data.title || id).trim(),
    summary: String(data.summary || '').trim(),
    runtime,
    model: data.model ? String(data.model).trim() : undefined,
    refs: Array.isArray(data.refs) ? data.refs.map(String) : [],
    body,
    source,
    filePath,
  };
}

function getExpertSearchDirs(cwd) {
  return [
    { source: 'workspace', dir: path.join(getWorkspaceDir(cwd), 'experts') },
    { source: 'global', dir: path.join(getSquadsHome(), 'experts') },
    { source: 'bundled', dir: path.join(getBundledCatalogDir(), 'experts') },
  ];
}

export function listExperts(cwd = process.cwd()) {
  const seen = new Map();
  for (const { source, dir } of getExpertSearchDirs(cwd)) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const expert = loadExpertFile(path.join(dir, entry.name), source);
      if (!seen.has(expert.id)) {
        seen.set(expert.id, expert);
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function resolveExpert(cwd, id) {
  validateSlug(id, 'expert id');
  for (const { source, dir } of getExpertSearchDirs(cwd)) {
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
  const available = listExperts(cwd).map((e) => e.id).join(', ');
  throw new Error(`Unknown expert "${id}". Available experts: ${available || '(none)'}`);
}

export function createExpert({
  cwd = process.cwd(),
  id,
  title,
  runtime = 'pi',
  summary = '',
  body = '',
  scope = 'global',
} = {}) {
  const cleanId = validateSlug(id, 'expert id');
  const cleanRuntime = String(runtime || 'pi').trim().toLowerCase();
  if (cleanRuntime !== 'pi' && cleanRuntime !== 'agy') {
    throw new Error(`Unsupported runtime "${runtime}". Expected "pi" or "agy".`);
  }
  const cleanTitle = String(title || cleanId).trim();
  const cleanSummary = String(summary || '').trim();
  const cleanBody =
    String(body || '').trim() ||
    `Own ${cleanTitle} responsibilities in this workspace. Inspect existing files before making changes, return clear file-cited findings, and ask before expanding scope.`;

  const targetDir =
    scope === 'workspace'
      ? path.join(getWorkspaceDir(cwd), 'experts')
      : path.join(getSquadsHome(), 'experts');
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(targetDir, `${cleanId}.md`);
  if (fs.existsSync(filePath)) {
    throw new Error(`Expert "${cleanId}" already exists at ${filePath}.`);
  }

  const frontmatter = [
    '---',
    `id: ${cleanId}`,
    `title: ${JSON.stringify(cleanTitle)}`,
    `runtime: ${cleanRuntime}`,
    ...(cleanSummary ? [`summary: ${JSON.stringify(cleanSummary)}`] : []),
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
