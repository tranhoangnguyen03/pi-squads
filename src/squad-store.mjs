import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveExpert } from './experts.mjs';
import { resolveFormation } from './formations.mjs';
import {
  canonicalizeWorkspace,
  getSquadDir,
  getSquadsHome,
  getWorkspaceSquadsDir,
  validateSlug,
} from './paths.mjs';
import {
  formatLogEntry,
  renderCharter,
  renderKickoffMessage,
  renderMemberBrief,
  renderRegroupMessage,
  syncCharterRoster,
} from './render.mjs';

const SQUAD_SCHEMA = 1;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 5_000;

function squadJsonPath(squadDir) {
  return path.join(squadDir, 'squad.json');
}

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLockOwner(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

function parseLockEpoch(fileName) {
  const match = /^lock\.(\d+)$/.exec(fileName);
  return match ? Number(match[1]) : null;
}

function listLockEpochs(lockDir) {
  if (!fs.existsSync(lockDir)) return [];
  const epochs = [];
  for (const entry of fs.readdirSync(lockDir)) {
    const epoch = parseLockEpoch(entry);
    if (epoch !== null) epochs.push(epoch);
  }
  return epochs.sort((a, b) => a - b);
}

function withSquadLock(squadDir, fn) {
  const lockDir = path.join(path.dirname(squadDir), '.locks', path.basename(squadDir));
  fs.mkdirSync(lockDir, { recursive: true });
  const token = `${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let myEpoch = null;
  let myLockPath = null;

  while (myEpoch === null) {
    const epochs = listLockEpochs(lockDir);
    const maxEpoch = epochs.length > 0 ? epochs[epochs.length - 1] : 0;

    let canAdvance = maxEpoch === 0;
    if (maxEpoch > 0) {
      const currentPath = path.join(lockDir, `lock.${maxEpoch}`);
      const owner = readLockOwner(currentPath);
      if (owner?.state === 'released') {
        canAdvance = true;
      } else if (owner?.state === 'held' && owner.pid) {
        canAdvance = !isPidAlive(owner.pid);
      } else {
        try {
          const stat = fs.statSync(currentPath);
          canAdvance = Date.now() - stat.mtimeMs > LOCK_STALE_MS;
        } catch {
          canAdvance = true;
        }
      }
    }

    if (canAdvance) {
      const nextEpoch = maxEpoch + 1;
      const candidatePath = path.join(lockDir, `lock.${nextEpoch}`);
      const tmpPath = path.join(lockDir, `.cand-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
      let published = false;
      try {
        // Write full owner record first, then publish exclusively via atomic linkSync (never an empty epoch file)
        fs.writeFileSync(
          tmpPath,
          `${JSON.stringify({ state: 'held', epoch: nextEpoch, pid: process.pid, token })}\n`,
          'utf8'
        );
        try {
          fs.linkSync(tmpPath, candidatePath);
          published = true;
        } catch (err) {
          if (err?.code !== 'EEXIST') throw err;
        }
      } finally {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore
        }
      }

      if (published) {
        const afterEpochs = listLockEpochs(lockDir);
        const afterMax = afterEpochs.length > 0 ? afterEpochs[afterEpochs.length - 1] : nextEpoch;
        if (afterMax === nextEpoch) {
          myEpoch = nextEpoch;
          myLockPath = candidatePath;
          // Prune strictly older epochs; never touch current or newer epochs
          for (const oldEpoch of afterEpochs) {
            if (oldEpoch < nextEpoch) {
              try {
                fs.rmSync(path.join(lockDir, `lock.${oldEpoch}`), { force: true });
              } catch {
                // ignore
              }
            }
          }
          break;
        }
        // A higher epoch already won while we were advancing; drop only our superseded file and retry
        try {
          fs.rmSync(candidatePath, { force: true });
        } catch {
          // ignore
        }
      }
    }

    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for squad lock (${lockDir}). Retry the command.`);
    }
    sleepSync(15);
  }

  try {
    return fn();
  } finally {
    // Release by transitioning our epoch file to "released" (epoch never moves backward)
    try {
      const current = readLockOwner(myLockPath);
      if (current?.token === token) {
        writeJsonAtomic(myLockPath, { state: 'released', epoch: myEpoch, releasedAt: new Date().toISOString() });
      }
    } catch {
      // ignore
    }
  }
}

function writeJsonAtomic(filePath, value) {
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = `${filePath}.tmp.${suffix}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function computeSquadStatus(seats) {
  if (seats.some((s) => s.state === 'active')) return 'active';
  if (seats.some((s) => s.state === 'parked')) return 'parked';
  if (seats.some((s) => s.state === 'pending')) return 'preparing';
  return 'retired';
}

function validateUuid(value, label = 'peer-id') {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value.trim())) {
    throw new Error(
      `Invalid ${label} "${value}". Expected an exact pi-comms peer UUID (e.g. 11111111-1111-4111-8111-111111111111), not a display name.`
    );
  }
  return value.trim().toLowerCase();
}

function updateCharterFile(squad) {
  if (!squad.charter || !fs.existsSync(squad.charter)) return;
  const current = fs.readFileSync(squad.charter, 'utf8');
  const updated = syncCharterRoster(current, squad.seats);
  if (updated !== current) {
    fs.writeFileSync(squad.charter, updated, 'utf8');
  }
}

function loadSquadFile(cwd, squadName) {
  const squadDir = getSquadDir(cwd, squadName);
  const manifestPath = squadJsonPath(squadDir);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Squad "${squadName}" was not found for workspace "${canonicalizeWorkspace(cwd)}". Run "pi-squads list --all" to see saved squads.`
    );
  }
  const squad = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return { squad, squadDir, manifestPath };
}

function parseSeatInput(rawSpec) {
  const colonIdx = rawSpec.indexOf(':');
  if (colonIdx !== -1) {
    const role = validateSlug(rawSpec.slice(0, colonIdx).trim(), 'role alias');
    const expert = validateSlug(rawSpec.slice(colonIdx + 1).trim(), 'expert id');
    return { role, expert };
  }
  const expert = validateSlug(rawSpec.trim(), 'expert id');
  return { role: null, expert };
}

function deriveDefaultRole(expertId, usedRoles) {
  const short = expertId.replace(/-(engineer|specialist|consultant|strategist|analyst)$/, '') || expertId;
  if (!usedRoles.has(short)) {
    usedRoles.add(short);
    return short;
  }
  let n = 2;
  while (usedRoles.has(`${short}-${n}`)) n += 1;
  const candidate = `${short}-${n}`;
  usedRoles.add(candidate);
  return candidate;
}

function normalizeRuntime(runtime, label) {
  const value = String(runtime).trim().toLowerCase();
  if (value !== 'pi' && value !== 'agy') {
    throw new Error(`Invalid runtime "${runtime}" for ${label}. Expected "pi" or "agy".`);
  }
  return value;
}

function resolveSeatOverrides(seats, overrideMap, flagLabel) {
  const byRole = new Map();
  for (const [key, value] of Object.entries(overrideMap)) {
    if (key === '*') continue;
    const exactRole = seats.find((s) => s.role === key);
    if (exactRole) {
      byRole.set(exactRole.role, value);
      continue;
    }
    const matchingByExpert = seats.filter((s) => s.expert === key);
    if (matchingByExpert.length === 1) {
      byRole.set(matchingByExpert[0].role, value);
      continue;
    }
    if (matchingByExpert.length > 1) {
      const roles = matchingByExpert.map((s) => s.role).join(', ');
      throw new Error(
        `Ambiguous ${flagLabel} key "${key}" matches multiple seats (${roles}). Use an exact role name or "${flagLabel} <value>" for all seats.`
      );
    }
    const validRoles = seats.map((s) => s.role).join(', ');
    throw new Error(
      `Unknown ${flagLabel} key "${key}". Resolved seat roles are: ${validRoles}. (Tip: pass "${flagLabel} <value>" without "=" to apply to all seats.)`
    );
  }
  return byRole;
}

export function prepareSquad({
  cwd = process.cwd(),
  squadName,
  expertSpecs = [],
  formationName,
  goal = '',
  runtimeOverrides = {},
  modelOverrides = {},
  dryRun = false,
}) {
  validateSlug(squadName, 'squad name');
  const workspace = canonicalizeWorkspace(cwd);
  const squadDir = getSquadDir(workspace, squadName);

  const buildPlan = () => {
    const manifestPath = squadJsonPath(squadDir);
    if (fs.existsSync(manifestPath)) {
      const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const allPending =
        Array.isArray(existing.seats) &&
        existing.seats.every((s) => s.state === 'pending' && !s.peerId);
      if (!allPending) {
        throw new Error(
          `Squad "${squadName}" already exists for workspace "${workspace}" (${squadDir}) with bound seats. Use "regroup", "add", or choose a new squad name.`
        );
      }
    }

    let requestedSeats = [];
    if (formationName) {
      const formation = resolveFormation(workspace, formationName);
      requestedSeats = formation.seats.map((s) => ({
        role: validateSlug(s.role, 'role alias'),
        expert: validateSlug(s.expert, 'expert id'),
        runtime: s.runtime,
        model: s.model,
      }));
    }

    for (const rawSpec of expertSpecs) {
      requestedSeats.push(parseSeatInput(rawSpec));
    }

    if (requestedSeats.length === 0) {
      throw new Error('Specify at least one expert or a --formation when preparing a squad.');
    }

    const usedRoles = new Set();
    for (const req of requestedSeats) {
      if (req.role) {
        if (usedRoles.has(req.role)) {
          throw new Error(`Duplicate role "${req.role}" in squad "${squadName}".`);
        }
        usedRoles.add(req.role);
      }
    }

    const draftSeats = requestedSeats.map((req) => {
      const expert = resolveExpert(workspace, req.expert);
      const role = req.role ?? deriveDefaultRole(expert.id, usedRoles);
      return { req, expert, role };
    });

    const runtimeByRole = resolveSeatOverrides(
      draftSeats.map((d) => ({ role: d.role, expert: d.expert.id })),
      runtimeOverrides,
      '--runtime'
    );
    const modelByRole = resolveSeatOverrides(
      draftSeats.map((d) => ({ role: d.role, expert: d.expert.id })),
      modelOverrides,
      '--model'
    );

    const resolvedSeats = draftSeats.map(({ req, expert, role }) => {
      const runtime = normalizeRuntime(
        runtimeByRole.get(role) ?? runtimeOverrides['*'] ?? req.runtime ?? expert.runtime,
        `seat "${role}"`
      );
      const model = modelByRole.get(role) ?? modelOverrides['*'] ?? req.model ?? expert.model;
      const peerName = `${squadName}.${role}`;
      const briefPath = path.join(squadDir, 'members', `${role}.md`);

      return {
        role,
        expert: expert.id,
        expertTitle: expert.title,
        runtime,
        ...(model ? { model } : {}),
        peerName,
        peerId: null,
        cwd: workspace,
        briefPath,
        kickoffMessageId: null,
        state: 'pending',
        _expertObj: expert,
      };
    });

    const createdAt = new Date().toISOString();
    const charterPath = path.join(squadDir, 'CHARTER.md');
    const logPath = path.join(squadDir, 'log.md');
    const artifactsDir = path.join(squadDir, 'artifacts');
    const membersDir = path.join(squadDir, 'members');

    const storedSeats = resolvedSeats.map(({ _expertObj, ...rest }) => rest);
    const squad = {
      schema: SQUAD_SCHEMA,
      name: squadName,
      workspace,
      squadDir,
      status: computeSquadStatus(storedSeats),
      topology: 'hub-spoke',
      ...(formationName ? { formation: formationName } : {}),
      createdAt,
      updatedAt: createdAt,
      charter: charterPath,
      log: logPath,
      artifactsDir,
      seats: storedSeats,
    };

    const spawnSpecs = storedSeats.map((seat) => ({
      role: seat.role,
      expert: seat.expert,
      runtime: seat.runtime,
      peerName: seat.peerName,
      cwd: seat.cwd,
      ...(seat.model ? { model: seat.model } : {}),
      briefPath: seat.briefPath,
      kickoffText: renderKickoffMessage({
        squadName,
        seat,
        charterPath,
        logPath,
        artifactsDir,
      }),
    }));

    if (dryRun) {
      return { dryRun: true, squad, spawnSpecs };
    }

    const isRePrepare = fs.existsSync(manifestPath);
    fs.mkdirSync(membersDir, { recursive: true });
    fs.mkdirSync(artifactsDir, { recursive: true });

    // Remove only stale member briefs for roles dropped during re-prepare; preserve artifacts, log, and charter edits
    if (isRePrepare) {
      const nextRoleFiles = new Set(resolvedSeats.map((s) => `${s.role}.md`));
      for (const entry of fs.readdirSync(membersDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.md') && !nextRoleFiles.has(entry.name)) {
          fs.rmSync(path.join(membersDir, entry.name), { force: true });
        }
      }
    }

    if (isRePrepare && fs.existsSync(charterPath)) {
      const existingCharter = fs.readFileSync(charterPath, 'utf8');
      fs.writeFileSync(charterPath, syncCharterRoster(existingCharter, resolvedSeats), 'utf8');
    } else {
      fs.writeFileSync(
        charterPath,
        renderCharter({
          squadName,
          workspace,
          goal,
          seats: resolvedSeats,
          createdAt,
          logPath,
          artifactsDir,
        }),
        'utf8'
      );
    }

    for (const seat of resolvedSeats) {
      fs.writeFileSync(
        seat.briefPath,
        renderMemberBrief({
          squadName,
          workspace,
          seat,
          expert: seat._expertObj,
          charterPath,
          logPath,
          artifactsDir,
        }),
        'utf8'
      );
    }

    const logEntry = formatLogEntry({
      timestamp: createdAt,
      who: 'Main',
      text: `${isRePrepare ? 'Re-prepared' : 'Prepared'} squad "${squadName}" with seats: ${resolvedSeats.map((s) => `${s.role} (${s.expert}/${s.runtime})`).join(', ')}.${goal ? ` Goal: ${goal}` : ''}`,
    });
    if (isRePrepare && fs.existsSync(logPath)) {
      fs.appendFileSync(logPath, logEntry, 'utf8');
    } else {
      const initialLog = `# Squad Log — ${squadName}\n\n> Append-only bulletin board. Add dated one-liners at the bottom; never rewrite past lines.\n\n${logEntry}`;
      fs.writeFileSync(logPath, initialLog, 'utf8');
    }
    writeJsonAtomic(manifestPath, squad);

    return { dryRun: false, squad, spawnSpecs };
  };

  return dryRun ? buildPlan() : withSquadLock(squadDir, buildPlan);
}

export function bindSeats({ cwd = process.cwd(), squadName, bindings }) {
  if (!Array.isArray(bindings) || bindings.length === 0) {
    throw new Error('Provide at least one seat binding (--role <role> --peer-id <uuid> or <role>=<uuid>).');
  }
  const squadDir = getSquadDir(cwd, squadName);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    const now = new Date().toISOString();
    const bound = [];
    const seenRoles = new Set();

    for (const item of bindings) {
      const role = validateSlug(item.role, 'role');
      if (seenRoles.has(role)) {
        throw new Error(`Duplicate role "${role}" in bind call. Specify each role at most once.`);
      }
      seenRoles.add(role);
      const peerId = validateUuid(item.peerId, 'peer-id');
      const seat = squad.seats.find((s) => s.role === role);
      if (!seat) {
        throw new Error(`Role "${role}" not found in squad "${squadName}".`);
      }
      const duplicate = squad.seats.find(
        (s) => s.role !== role && s.state !== 'retired' && s.peerId === peerId
      );
      if (duplicate) {
        throw new Error(
          `Peer UUID "${peerId}" is already bound to seat "${duplicate.role}" in squad "${squadName}".`
        );
      }

      seat.peerId = peerId;
      seat.state = 'active';
      seat.boundAt = now;
      delete seat.retiredAt;
      delete seat.retiredReason;
      if (item.kickoffMessageId) {
        seat.kickoffMessageId = String(item.kickoffMessageId).trim();
      }
      bound.push(seat);
    }

    squad.status = computeSquadStatus(squad.seats);
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    const logLines = bound
      .map((seat) =>
        formatLogEntry({
          timestamp: now,
          who: 'Main',
          text: `Bound seat "${seat.role}" (${seat.peerName}) to peer ${seat.peerId}.`,
        })
      )
      .join('');
    fs.appendFileSync(squad.log, logLines, 'utf8');

    return { squad, seat: bound[0], boundSeats: bound };
  });
}

export function bindSeat({ cwd = process.cwd(), squadName, role, peerId, kickoffMessageId }) {
  return bindSeats({ cwd, squadName, bindings: [{ role, peerId, kickoffMessageId }] });
}

export function getSquadStatus({ cwd = process.cwd(), squadName }) {
  const { squad } = loadSquadFile(cwd, squadName);
  const seats = squad.seats.map((seat) => ({
    ...seat,
    kickoffText: renderKickoffMessage({
      squadName: squad.name,
      seat,
      charterPath: squad.charter,
      logPath: squad.log,
      artifactsDir: squad.artifactsDir,
    }),
  }));
  return {
    squad: { ...squad, seats },
    filesExist: {
      charter: fs.existsSync(squad.charter),
      log: fs.existsSync(squad.log),
      artifactsDir: fs.existsSync(squad.artifactsDir),
    },
  };
}

export function listSquads({ cwd = process.cwd(), all = false } = {}) {
  const squads = [];

  function collectFromSquadsDir(squadsDir) {
    if (!fs.existsSync(squadsDir)) return;
    for (const entry of fs.readdirSync(squadsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = squadJsonPath(path.join(squadsDir, entry.name));
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const squad = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        squads.push({
          name: squad.name,
          status: squad.status,
          workspace: squad.workspace,
          squadDir: squad.squadDir,
          activeSeats: squad.seats.filter((s) => s.state === 'active').length,
          parkedSeats: squad.seats.filter((s) => s.state === 'parked').length,
          totalSeats: squad.seats.length,
          updatedAt: squad.updatedAt || squad.createdAt,
        });
      } catch {
        // Ignore malformed entries during listing
      }
    }
  }

  if (all) {
    const workspacesRoot = path.join(getSquadsHome(), 'workspaces');
    if (fs.existsSync(workspacesRoot)) {
      for (const wsEntry of fs.readdirSync(workspacesRoot, { withFileTypes: true })) {
        if (wsEntry.isDirectory()) {
          collectFromSquadsDir(path.join(workspacesRoot, wsEntry.name, 'squads'));
        }
      }
    }
  } else {
    collectFromSquadsDir(getWorkspaceSquadsDir(cwd));
  }

  return squads.sort((a, b) => a.name.localeCompare(b.name));
}

export function parkSquad({ cwd = process.cwd(), squadName, note = '' }) {
  const squadDir = getSquadDir(cwd, squadName);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    const now = new Date().toISOString();

    const newlyParked = [];
    for (const seat of squad.seats) {
      if (seat.state === 'active') {
        seat.state = 'parked';
        seat.parkedAt = now;
        if (seat.peerId) {
          newlyParked.push({
            role: seat.role,
            peerName: seat.peerName,
            peerId: seat.peerId,
            runtime: seat.runtime,
          });
        }
      }
    }

    const parkedSeats = squad.seats
      .filter((s) => s.state === 'parked' && s.peerId)
      .map((s) => ({
        role: s.role,
        peerName: s.peerName,
        peerId: s.peerId,
        runtime: s.runtime,
      }));

    const alreadyParked = newlyParked.length === 0 && parkedSeats.length > 0;
    squad.status = computeSquadStatus(squad.seats);
    if (squad.status === 'parked') {
      squad.parkedAt = now;
    }
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    if (newlyParked.length > 0 || note) {
      fs.appendFileSync(
        squad.log,
        formatLogEntry({
          timestamp: now,
          who: 'Main',
          text: `Parked squad "${squadName}" (${parkedSeats.length} bound seat(s)).${note ? ` Note: ${note}` : ''}`,
        }),
        'utf8'
      );
    }

    return {
      squad,
      seatsToStop: parkedSeats,
      newlyParkedSeats: newlyParked,
      alreadyParked,
    };
  });
}

export function regroupSquad({ cwd = process.cwd(), squadName, focus = '' }) {
  const squadDir = getSquadDir(cwd, squadName);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    const now = new Date().toISOString();

    const seatsToWake = [];
    const pendingSeats = [];

    for (const seat of squad.seats) {
      if ((seat.state === 'parked' || seat.state === 'active') && seat.peerId) {
        seat.state = 'active';
        seatsToWake.push({
          role: seat.role,
          expert: seat.expert,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          cwd: seat.cwd,
          ...(seat.model ? { model: seat.model } : {}),
          briefPath: seat.briefPath,
          reminderText: renderRegroupMessage({
            squadName,
            seat,
            charterPath: squad.charter,
            focus,
          }),
        });
      } else if (seat.state === 'pending' || (!seat.peerId && seat.state !== 'retired')) {
        pendingSeats.push({
          role: seat.role,
          expert: seat.expert,
          runtime: seat.runtime,
          peerName: seat.peerName,
          cwd: seat.cwd,
          ...(seat.model ? { model: seat.model } : {}),
          briefPath: seat.briefPath,
          kickoffText: renderKickoffMessage({
            squadName,
            seat,
            charterPath: squad.charter,
            logPath: squad.log,
            artifactsDir: squad.artifactsDir,
          }),
        });
      }
    }

    squad.status = computeSquadStatus(squad.seats);
    if (seatsToWake.length > 0) {
      squad.regroupedAt = now;
    }
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    if (seatsToWake.length > 0) {
      fs.appendFileSync(
        squad.log,
        formatLogEntry({
          timestamp: now,
          who: 'Main',
          text: `Regrouping squad "${squadName}" (${seatsToWake.length} seat(s)).${focus ? ` Focus: ${focus}` : ''}`,
        }),
        'utf8'
      );
    }

    return { squad, seatsToWake, pendingSeats };
  });
}

export function addSeat({ cwd = process.cwd(), squadName, expertId, role, runtime, model }) {
  const squadDir = getSquadDir(cwd, squadName);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    const parsed = parseSeatInput(expertId);
    if (role && parsed.role && role !== parsed.role) {
      throw new Error(
        `Conflicting role specification: positional "${expertId}" and --role "${role}". Specify one.`
      );
    }
    const effectiveExpertId = parsed.expert;
    const effectiveRole = role ?? parsed.role;
    const expert = resolveExpert(squad.workspace, effectiveExpertId);
    const usedRoles = new Set(squad.seats.map((s) => s.role));

    let resolvedRole;
    if (effectiveRole) {
      validateSlug(effectiveRole, 'role');
      if (usedRoles.has(effectiveRole)) {
        throw new Error(`Role "${effectiveRole}" already exists in squad "${squadName}". Choose a distinct --role.`);
      }
      resolvedRole = effectiveRole;
    } else {
      resolvedRole = deriveDefaultRole(expert.id, usedRoles);
    }

    const resolvedRuntime = normalizeRuntime(runtime ?? expert.runtime, `seat "${resolvedRole}"`);
    const resolvedModel = model ?? expert.model;
    const peerName = `${squadName}.${resolvedRole}`;
    const briefPath = path.join(squadDir, 'members', `${resolvedRole}.md`);
    const now = new Date().toISOString();

    const seat = {
      role: resolvedRole,
      expert: expert.id,
      expertTitle: expert.title,
      runtime: resolvedRuntime,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      peerName,
      peerId: null,
      cwd: squad.workspace,
      briefPath,
      kickoffMessageId: null,
      state: 'pending',
      addedAt: now,
    };

    fs.writeFileSync(
      briefPath,
      renderMemberBrief({
        squadName,
        workspace: squad.workspace,
        seat,
        expert,
        charterPath: squad.charter,
        logPath: squad.log,
        artifactsDir: squad.artifactsDir,
      }),
      'utf8'
    );

    squad.seats.push(seat);
    squad.status = computeSquadStatus(squad.seats);
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    fs.appendFileSync(
      squad.log,
      formatLogEntry({
        timestamp: now,
        who: 'Main',
        text: `Added seat "${resolvedRole}" (${expert.id}/${resolvedRuntime}) to squad "${squadName}".`,
      }),
      'utf8'
    );

    const spawnSpec = {
      role: seat.role,
      expert: seat.expert,
      runtime: seat.runtime,
      peerName: seat.peerName,
      cwd: seat.cwd,
      ...(seat.model ? { model: seat.model } : {}),
      briefPath: seat.briefPath,
      kickoffText: renderKickoffMessage({
        squadName,
        seat,
        charterPath: squad.charter,
        logPath: squad.log,
        artifactsDir: squad.artifactsDir,
      }),
    };

    return { squad, seat, spawnSpec };
  });
}

function isPeerHeldByOtherLiveSeat(peerId, currentSquadDir, currentRole) {
  const workspacesRoot = path.join(getSquadsHome(), 'workspaces');
  if (!fs.existsSync(workspacesRoot)) return false;
  for (const wsEntry of fs.readdirSync(workspacesRoot, { withFileTypes: true })) {
    if (!wsEntry.isDirectory()) continue;
    const squadsDir = path.join(workspacesRoot, wsEntry.name, 'squads');
    if (!fs.existsSync(squadsDir)) continue;
    for (const sqEntry of fs.readdirSync(squadsDir, { withFileTypes: true })) {
      if (!sqEntry.isDirectory()) continue;
      const candidateDir = path.join(squadsDir, sqEntry.name);
      const manifestPath = squadJsonPath(candidateDir);
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const other = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        for (const s of other.seats || []) {
          if (candidateDir === currentSquadDir && s.role === currentRole) continue;
          if (s.state !== 'retired' && s.peerId === peerId) return true;
        }
      } catch {
        // ignore unreadable manifests
      }
    }
  }
  return false;
}

export function retireSeat({ cwd = process.cwd(), squadName, role, reason = '' }) {
  validateSlug(role, 'role');
  const squadDir = getSquadDir(cwd, squadName);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    const seat = squad.seats.find((s) => s.role === role);
    if (!seat) {
      throw new Error(`Role "${role}" not found in squad "${squadName}".`);
    }

    const reusedByLiveSeat = seat.peerId ? isPeerHeldByOtherLiveSeat(seat.peerId, squadDir, role) : false;
    const stopTarget =
      seat.peerId && !reusedByLiveSeat
        ? { role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime }
        : null;

    if (seat.state === 'retired') {
      return { squad, seat, stopTarget, alreadyRetired: true };
    }

    const now = new Date().toISOString();
    seat.state = 'retired';
    seat.retiredAt = now;
    if (reason) seat.retiredReason = reason;

    squad.status = computeSquadStatus(squad.seats);
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    fs.appendFileSync(
      squad.log,
      formatLogEntry({
        timestamp: now,
        who: 'Main',
        text: `Retired seat "${role}" (${seat.peerName}).${reason ? ` Reason: ${reason}` : ''}`,
      }),
      'utf8'
    );

    return {
      squad,
      seat,
      alreadyRetired: false,
      stopTarget,
    };
  });
}

export function appendSquadLog({ cwd = process.cwd(), squadName, who = 'Main', text }) {
  if (!text || !String(text).trim()) {
    throw new Error('Missing required --text for log entry.');
  }
  const squadDir = getSquadDir(cwd, squadName);
  return withSquadLock(squadDir, () => {
    const { squad } = loadSquadFile(cwd, squadName);
    const entry = formatLogEntry({ who, text });
    fs.appendFileSync(squad.log, entry, 'utf8');
    return { logPath: squad.log, entry: entry.trim() };
  });
}
