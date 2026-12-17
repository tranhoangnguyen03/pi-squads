import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock, writeJsonAtomic } from './locks.mjs';
import {
  canonicalizeWorkspace,
  captureCheckoutEvidence,
  getSquadsHome,
  resolveProjectIdentity,
} from './paths.mjs';

const MEMORY_SCHEMA = 1;

export function normalizeArea(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'general';
}

function memoryFilePathForKey(projectKey, env = process.env) {
  return path.join(getSquadsHome(env), 'projects', projectKey, 'memory', 'memory.json');
}

function memoryLockDirForKey(projectKey, env = process.env) {
  return path.join(getSquadsHome(env), 'projects', projectKey, '.locks', 'memory');
}

function createEmptyStore(identity) {
  const now = new Date().toISOString();
  return {
    schema: MEMORY_SCHEMA,
    projectKey: identity.projectKey,
    displayName: identity.displayName,
    anchorKind: identity.anchorKind,
    anchorPath: identity.anchorPath,
    createdAt: now,
    updatedAt: now,
    nextLooseEndSeq: 1,
    nextLessonSeq: 1,
    looseEnds: [],
    lessons: [],
  };
}

function readMemoryStoreForIdentity(identity, env = process.env) {
  const filePath = memoryFilePathForKey(identity.projectKey, env);
  if (!fs.existsSync(filePath)) {
    return { identity, filePath, store: createEmptyStore(identity), exists: false };
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const store = {
    ...createEmptyStore(identity),
    ...parsed,
    looseEnds: Array.isArray(parsed.looseEnds) ? parsed.looseEnds : [],
    lessons: Array.isArray(parsed.lessons) ? parsed.lessons : [],
  };
  return { identity, filePath, store, exists: true };
}

function readMemoryStore(cwd, env = process.env) {
  const identity = resolveProjectIdentity(cwd, env);
  return readMemoryStoreForIdentity(identity, env);
}

function withProjectMemoryLock(cwd, fn, env = process.env) {
  const identity = resolveProjectIdentity(cwd, env);
  return withFileLock(memoryLockDirForKey(identity.projectKey, env), () => {
    const ctx = readMemoryStoreForIdentity(identity, env);
    return fn(ctx);
  });
}

function makeShortKey(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex').slice(0, 10);
}

function formatSeqId(prefix, seq) {
  return `${prefix}-${String(seq).padStart(3, '0')}`;
}

function allocateNextSeqId(prefix, items, currentSeq = 1) {
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  let maxNum = 0;
  const used = new Set();
  for (const item of items) {
    if (!item?.id) continue;
    const upper = String(item.id).toUpperCase();
    used.add(upper);
    const m = re.exec(upper);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  let seq = Math.max(Number(currentSeq) || 1, maxNum + 1);
  while (used.has(formatSeqId(prefix, seq))) {
    seq += 1;
  }
  return { id: formatSeqId(prefix, seq), nextSeq: seq + 1 };
}

function normalizeSource(source, cwd) {
  const now = new Date().toISOString();
  const ev = source?.checkoutEvidence || captureCheckoutEvidence(cwd);
  return {
    type: source?.type || 'direct',
    ...(source?.squadName ? { squadName: source.squadName } : {}),
    ...(source?.missionId ? { missionId: source.missionId } : {}),
    ...(source?.checkpointId ? { checkpointId: source.checkpointId } : {}),
    ...(source?.closeoutId ? { closeoutId: source.closeoutId } : {}),
    ...(source?.request ? { request: String(source.request).trim() } : {}),
    checkout: ev.checkout,
    checkoutKey: ev.checkoutKey,
    ...(ev.branch ? { branch: ev.branch } : {}),
    ...(ev.commit ? { commit: ev.commit } : {}),
    ...(typeof ev.dirty === 'boolean' ? { dirty: ev.dirty } : {}),
    recordedAt: source?.recordedAt || now,
  };
}

/**
 * Idempotently upsert deliberate loose ends into Per-Project Long-Term Memory.
 * - Replaying an old Checkpoint or Finish retry updates open items in place
 *   (matching by permanent `id` or `sourceCandidateKey`) and NEVER duplicates them.
 * - Zero resurrection: once a loose end is marked `done` or `dropped`, replaying
 *   an older wrap-up or checkpoint leaves it permanently closed and records it
 *   under `skippedClosed`. (Genuinely recurring issues pass `linkedFromId` with
 *   a new candidate key/ID.)
 */
export function recordLooseEnds({ cwd = process.cwd(), items = [], source = {}, env = process.env }) {
  if (!Array.isArray(items) || items.length === 0) {
    const { identity } = readMemoryStore(cwd, env);
    return { projectKey: identity.projectKey, recorded: [], updated: [], skippedClosed: [] };
  }

  return withProjectMemoryLock(
    cwd,
    ({ identity, filePath, store }) => {
      const now = new Date().toISOString();
      const baseSource = normalizeSource(source, cwd);
      const recorded = [];
      const updated = [];
      const skippedClosed = [];

      for (const raw of items) {
        const text = String(typeof raw === 'string' ? raw : raw?.text || '').trim();
        if (!text) continue;

        const explicitId = typeof raw === 'object' && raw?.id ? String(raw.id).trim().toUpperCase() : null;
        const area = normalizeArea(typeof raw === 'object' ? raw?.area : '');
        const owner = String((typeof raw === 'object' ? raw?.owner : '') || 'unassigned').trim();
        const clearingCondition = String((typeof raw === 'object' ? raw?.clearingCondition : '') || '').trim();
        const linkedFromId =
          typeof raw === 'object' && raw?.linkedFromId ? String(raw.linkedFromId).trim().toUpperCase() : null;

        const candidateKey =
          typeof raw === 'object' && raw?.sourceCandidateKey
            ? String(raw.sourceCandidateKey).trim()
            : baseSource.missionId
              ? `${baseSource.missionId}:${area}:${makeShortKey(text.toLowerCase())}`
              : null;

        // Explicit ID is authoritative; only fall back to candidateKey when no explicit ID is supplied.
        const existing = explicitId
          ? store.looseEnds.find((le) => le.id === explicitId)
          : candidateKey
            ? store.looseEnds.find((le) => le.sourceCandidateKey === candidateKey)
            : null;

        if (existing) {
          if (existing.status === 'done' || existing.status === 'dropped') {
            skippedClosed.push({ id: existing.id, status: existing.status, text: existing.text });
            continue;
          }
          existing.text = text;
          if (area !== 'general' || !existing.area) existing.area = area;
          if (owner && owner !== 'unassigned') existing.owner = owner;
          if (clearingCondition) existing.clearingCondition = clearingCondition;
          existing.updatedAt = now;
          existing.lastSeenSource = baseSource;
          updated.push(existing);
          continue;
        }

        let id;
        if (explicitId) {
          id = explicitId;
          const m = /^LE-(\d+)$/i.exec(explicitId);
          if (m) {
            store.nextLooseEndSeq = Math.max(store.nextLooseEndSeq || 1, Number(m[1]) + 1);
          }
        } else {
          const alloc = allocateNextSeqId('LE', store.looseEnds, store.nextLooseEndSeq);
          id = alloc.id;
          store.nextLooseEndSeq = alloc.nextSeq;
        }
        const entry = {
          id,
          ...(candidateKey ? { sourceCandidateKey: candidateKey } : {}),
          text,
          area,
          owner,
          ...(clearingCondition ? { clearingCondition } : {}),
          status: 'open',
          ...(linkedFromId ? { linkedFromId } : {}),
          source: baseSource,
          createdAt: now,
          updatedAt: now,
        };
        store.looseEnds.push(entry);
        recorded.push(entry);
      }

      if (recorded.length > 0 || updated.length > 0) {
        store.updatedAt = now;
        writeJsonAtomic(filePath, store);
      }

      return {
        projectKey: identity.projectKey,
        recorded,
        updated,
        skippedClosed,
      };
    },
    env
  );
}

/**
 * Permanently mark an open loose end as `done` or `dropped` (never deleted,
 * so replaying an old wrap-up can never resurrect it).
 */
export function resolveLooseEnd({ cwd = process.cwd(), id, status = 'done', note = '', env = process.env }) {
  const cleanId = String(id || '').trim().toUpperCase();
  const cleanStatus = String(status || 'done').trim().toLowerCase();
  if (cleanStatus !== 'done' && cleanStatus !== 'dropped') {
    throw new Error(`Invalid loose-end resolution status "${status}". Expected "done" or "dropped".`);
  }

  return withProjectMemoryLock(
    cwd,
    ({ identity, filePath, store }) => {
      const target = store.looseEnds.find((le) => le.id === cleanId);
      if (!target) {
        throw new Error(`Loose end "${cleanId}" was not found in project "${identity.projectKey}".`);
      }
      const alreadyClosed = target.status === 'done' || target.status === 'dropped';
      if (alreadyClosed) {
        return { projectKey: identity.projectKey, looseEnd: target, alreadyClosed: true };
      }
      const now = new Date().toISOString();
      target.status = cleanStatus;
      target.resolvedAt = now;
      target.updatedAt = now;
      if (note) target.resolutionNote = String(note).trim();
      store.updatedAt = now;
      writeJsonAtomic(filePath, store);
      return { projectKey: identity.projectKey, looseEnd: target, alreadyClosed: false };
    },
    env
  );
}

/**
 * Record Captain-approved project lessons (strictly opt-in, idempotent by sourceCandidateKey).
 */
export function recordLessons({ cwd = process.cwd(), items = [], source = {}, env = process.env }) {
  if (!Array.isArray(items) || items.length === 0) {
    const { identity } = readMemoryStore(cwd, env);
    return { projectKey: identity.projectKey, recorded: [], skippedExisting: [] };
  }

  return withProjectMemoryLock(
    cwd,
    ({ identity, filePath, store }) => {
      const now = new Date().toISOString();
      const baseSource = normalizeSource(source, cwd);
      const recorded = [];
      const skippedExisting = [];

      for (const raw of items) {
        const text = String(typeof raw === 'string' ? raw : raw?.text || '').trim();
        if (!text) continue;

        const area = normalizeArea(typeof raw === 'object' ? raw?.area : '');
        const candidateKey =
          typeof raw === 'object' && raw?.sourceCandidateKey
            ? String(raw.sourceCandidateKey).trim()
            : baseSource.missionId
              ? `${baseSource.missionId}:lesson:${area}:${makeShortKey(text.toLowerCase())}`
              : null;

        const existing = candidateKey
          ? store.lessons.find((ls) => ls.sourceCandidateKey === candidateKey)
          : null;
        if (existing) {
          skippedExisting.push(existing);
          continue;
        }

        const alloc = allocateNextSeqId('LS', store.lessons, store.nextLessonSeq);
        const id = alloc.id;
        store.nextLessonSeq = alloc.nextSeq;
        const entry = {
          id,
          ...(candidateKey ? { sourceCandidateKey: candidateKey } : {}),
          text,
          when: String((typeof raw === 'object' ? raw?.when : '') || '').trim(),
          area,
          status: 'active',
          source: baseSource,
          createdAt: now,
          updatedAt: now,
        };
        store.lessons.push(entry);
        recorded.push(entry);
      }

      if (recorded.length > 0) {
        store.updatedAt = now;
        writeJsonAtomic(filePath, store);
      }

      return { projectKey: identity.projectKey, recorded, skippedExisting };
    },
    env
  );
}

export function retireLesson({ cwd = process.cwd(), id, reason = '', env = process.env }) {
  const cleanId = String(id || '').trim().toUpperCase();
  return withProjectMemoryLock(
    cwd,
    ({ identity, filePath, store }) => {
      const target = store.lessons.find((ls) => ls.id === cleanId);
      if (!target) {
        throw new Error(`Lesson "${cleanId}" was not found in project "${identity.projectKey}".`);
      }
      const now = new Date().toISOString();
      target.status = 'retired';
      target.retiredAt = now;
      target.updatedAt = now;
      if (reason) target.retireReason = String(reason).trim();
      store.updatedAt = now;
      writeJsonAtomic(filePath, store);
      return { projectKey: identity.projectKey, lesson: target };
    },
    env
  );
}

export function replaceLesson({
  cwd = process.cwd(),
  id,
  text,
  when = '',
  area,
  source = {},
  env = process.env,
}) {
  const cleanId = String(id || '').trim().toUpperCase();
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new Error('Provide new lesson text when replacing an existing lesson.');
  }
  return withProjectMemoryLock(
    cwd,
    ({ identity, filePath, store }) => {
      const prev = store.lessons.find((ls) => ls.id === cleanId);
      if (!prev) {
        throw new Error(`Lesson "${cleanId}" was not found in project "${identity.projectKey}".`);
      }
      const nextArea = area ? normalizeArea(area) : prev.area || 'general';
      const nextWhen = String(when || prev.when || '').trim();
      if (prev.status === 'superseded' && prev.supersededBy) {
        const successor = store.lessons.find((ls) => ls.id === prev.supersededBy);
        if (successor && successor.text === cleanText && successor.area === nextArea && (successor.when || '') === nextWhen) {
          return { projectKey: identity.projectKey, replaced: prev, lesson: successor, alreadyReplaced: true };
        }
        throw new Error(
          `Lesson "${cleanId}" was already superseded by "${prev.supersededBy}". Replace "${prev.supersededBy}" instead.`
        );
      }
      if (prev.status === 'retired') {
        throw new Error(`Lesson "${cleanId}" is already retired. Add a new lesson instead.`);
      }
      const now = new Date().toISOString();
      const alloc = allocateNextSeqId('LS', store.lessons, store.nextLessonSeq);
      const newId = alloc.id;
      store.nextLessonSeq = alloc.nextSeq;
      const nextLesson = {
        id: newId,
        text: cleanText,
        when: nextWhen,
        area: nextArea,
        status: 'active',
        replacesId: prev.id,
        source: normalizeSource(source, cwd),
        createdAt: now,
        updatedAt: now,
      };
      prev.status = 'superseded';
      prev.supersededBy = newId;
      prev.updatedAt = now;
      store.lessons.push(nextLesson);
      store.updatedAt = now;
      writeJsonAtomic(filePath, store);
      return { projectKey: identity.projectKey, replaced: prev, lesson: nextLesson, alreadyReplaced: false };
    },
    env
  );
}

/**
 * Bounded selective retrieval ("Check everything, show selectively"):
 * - Checks every open loose end and active lesson in this project.
 * - Ranks exact-area lessons ahead of whole-project (`general`) lessons, then newest first.
 * - Caps display counts while always surfacing total open count + open counts in other areas
 *   so an area typo (`login` vs `auth`) never hides open obligations.
 * - Flags when an item's source checkout differs from the current checkout ("recorded in another checkout").
 */
export function queryProjectMemory({
  cwd = process.cwd(),
  area = '',
  maxLooseEndsShown = 5,
  maxLessonsShown = 3,
  includeClosed = false,
  env = process.env,
} = {}) {
  const { identity, store } = readMemoryStore(cwd, env);
  const currentCheckout = canonicalizeWorkspace(cwd);
  const requestedArea = area ? normalizeArea(area) : '';

  const annotateCheckoutScope = (item) => {
    const srcCheckout = item.source?.checkout || null;
    const fromOtherCheckout = Boolean(srcCheckout && srcCheckout !== currentCheckout);
    return {
      ...item,
      fromOtherCheckout,
      ...(fromOtherCheckout ? { checkoutNote: `recorded in another checkout (${srcCheckout})` } : {}),
    };
  };

  const openLooseEnds = store.looseEnds
    .filter((le) => le.status === 'open')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(annotateCheckoutScope);

  const closedLooseEnds = includeClosed
    ? store.looseEnds
        .filter((le) => le.status !== 'open')
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .map(annotateCheckoutScope)
    : [];

  const openCountsByArea = {};
  const areaSet = new Set();
  for (const le of openLooseEnds) {
    const a = le.area || 'general';
    openCountsByArea[a] = (openCountsByArea[a] || 0) + 1;
    if (a !== 'general') areaSet.add(a);
  }
  for (const ls of store.lessons) {
    if (ls.status === 'active' && ls.area && ls.area !== 'general') areaSet.add(ls.area);
  }

  let matchingLooseEnds;
  let otherAreasOpenCount = 0;
  if (!requestedArea || requestedArea === 'general') {
    matchingLooseEnds = openLooseEnds;
  } else {
    const exact = openLooseEnds.filter((le) => le.area === requestedArea);
    const projectWide = openLooseEnds.filter((le) => (le.area || 'general') === 'general');
    matchingLooseEnds = [...exact, ...projectWide];
    otherAreasOpenCount = openLooseEnds.length - matchingLooseEnds.length;
  }

  const shownLooseEnds = matchingLooseEnds.slice(0, maxLooseEndsShown);
  const hiddenMatchingLooseEndsCount = Math.max(0, matchingLooseEnds.length - shownLooseEnds.length);

  // Active lessons: exact area first, then whole-project ('general'), then newest first
  const activeLessons = store.lessons
    .filter((ls) => ls.status === 'active')
    .map(annotateCheckoutScope);

  let rankedLessons;
  if (!requestedArea || requestedArea === 'general') {
    rankedLessons = [...activeLessons].sort((a, b) => {
      const aGen = (a.area || 'general') === 'general' ? 0 : 1;
      const bGen = (b.area || 'general') === 'general' ? 0 : 1;
      if (aGen !== bGen) return aGen - bGen;
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
  } else {
    const exact = activeLessons
      .filter((ls) => ls.area === requestedArea)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const projectWide = activeLessons
      .filter((ls) => (ls.area || 'general') === 'general')
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    rankedLessons = [...exact, ...projectWide];
  }

  const shownLessons = rankedLessons.slice(0, maxLessonsShown);
  const hiddenLessonsCount = Math.max(0, rankedLessons.length - shownLessons.length);

  const summaryParts = [];
  if (openLooseEnds.length === 0) {
    summaryParts.push('0 open loose ends');
  } else if (requestedArea && requestedArea !== 'general') {
    const exactCount = openLooseEnds.filter((le) => le.area === requestedArea).length;
    summaryParts.push(
      `${openLooseEnds.length} open loose end(s) in project (${exactCount} in "${requestedArea}"${otherAreasOpenCount > 0 ? `, ${otherAreasOpenCount} in other areas` : ''})`
    );
  } else {
    summaryParts.push(`${openLooseEnds.length} open loose end(s) in project`);
  }
  if (activeLessons.length > 0) {
    summaryParts.push(`${activeLessons.length} active lesson(s)`);
  }

  return {
    projectKey: identity.projectKey,
    displayName: identity.displayName,
    anchorKind: identity.anchorKind,
    reconnected: identity.reconnected,
    checkout: currentCheckout,
    requestedArea: requestedArea || 'general',
    knownAreas: [...areaSet].sort(),
    summary: summaryParts.join(' · '),
    totalOpenLooseEnds: openLooseEnds.length,
    openCountsByArea,
    otherAreasOpenCount,
    looseEnds: shownLooseEnds,
    hiddenMatchingLooseEndsCount,
    totalActiveLessons: activeLessons.length,
    lessons: shownLessons,
    hiddenLessonsCount,
    ...(includeClosed ? { closedLooseEnds } : {}),
  };
}

export function listProjectMemories(env = process.env) {
  const projectsRoot = path.join(getSquadsHome(env), 'projects');
  if (!fs.existsSync(projectsRoot)) return [];
  const results = [];
  for (const entry of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const memPath = path.join(projectsRoot, entry.name, 'memory', 'memory.json');
    if (!fs.existsSync(memPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(memPath, 'utf8'));
      const openLooseEnds = Array.isArray(parsed.looseEnds)
        ? parsed.looseEnds.filter((l) => l.status === 'open').length
        : 0;
      const activeLessons = Array.isArray(parsed.lessons)
        ? parsed.lessons.filter((l) => l.status === 'active').length
        : 0;
      results.push({
        projectKey: parsed.projectKey || entry.name,
        displayName: parsed.displayName || entry.name,
        anchorKind: parsed.anchorKind || 'folder',
        anchorPath: parsed.anchorPath || null,
        openLooseEnds,
        activeLessons,
        updatedAt: parsed.updatedAt || parsed.createdAt || null,
      });
    } catch {
      // ignore corrupt entries during listing
    }
  }
  return results.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}
