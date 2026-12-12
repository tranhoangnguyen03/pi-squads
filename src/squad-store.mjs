import fs from 'node:fs';
import path from 'node:path';
import { resolveExpert } from './experts.mjs';
import { resolveFormation } from './formations.mjs';
import {
  canonicalizeWorkspace,
  getSquadDir,
  getSquadsHome,
  getWorkspaceDir,
  validateSlug,
} from './paths.mjs';
import {
  formatLogEntry,
  renderCharter,
  renderKickoffMessage,
  renderMemberBrief,
  renderRegroupMessage,
} from './render.mjs';

const SQUAD_SCHEMA = 1;

function squadJsonPath(squadDir) {
  return path.join(squadDir, 'squad.json');
}

function writeJsonAtomic(filePath, value) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadSquadFile(cwd, squadName) {
  const squadDir = getSquadDir(cwd, squadName);
  const manifestPath = squadJsonPath(squadDir);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Squad "${squadName}" was not found for workspace "${canonicalizeWorkspace(cwd)}". Run "pi-squads list" to see saved squads.`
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

export function prepareSquad({
  cwd = process.cwd(),
  squadName,
  expertSpecs = [],
  formationName,
  goal = '',
  runtimeOverrides = {},
  modelOverrides = {},
}) {
  validateSlug(squadName, 'squad name');
  const workspace = canonicalizeWorkspace(cwd);
  const squadDir = getSquadDir(workspace, squadName);
  const manifestPath = squadJsonPath(squadDir);

  if (fs.existsSync(manifestPath)) {
    throw new Error(
      `Squad "${squadName}" already exists for workspace "${workspace}" (${squadDir}). Use "regroup", "add", or choose a new squad name.`
    );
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
  const resolvedSeats = requestedSeats.map((req) => {
    const expert = resolveExpert(workspace, req.expert);
    let role;
    if (req.role) {
      if (usedRoles.has(req.role)) {
        throw new Error(`Duplicate role "${req.role}" in squad "${squadName}".`);
      }
      usedRoles.add(req.role);
      role = req.role;
    } else {
      role = deriveDefaultRole(expert.id, usedRoles);
    }

    const runtime = normalizeRuntime(
      runtimeOverrides[role] ?? runtimeOverrides['*'] ?? req.runtime ?? expert.runtime,
      `seat "${role}"`
    );
    const model = modelOverrides[role] ?? modelOverrides['*'] ?? req.model ?? expert.model;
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

  fs.mkdirSync(membersDir, { recursive: true });
  fs.mkdirSync(artifactsDir, { recursive: true });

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

  const initialLog = `# Squad Log — ${squadName}\n\n> Append-only bulletin board. Add dated one-liners at the bottom; never rewrite past lines.\n\n${formatLogEntry({
    timestamp: createdAt,
    who: 'Main',
    text: `Prepared squad "${squadName}" with seats: ${resolvedSeats.map((s) => `${s.role} (${s.expert}/${s.runtime})`).join(', ')}.${goal ? ` Goal: ${goal}` : ''}`,
  })}`;
  fs.writeFileSync(logPath, initialLog, 'utf8');

  const storedSeats = resolvedSeats.map(({ _expertObj, expertTitle, ...rest }) => rest);
  const squad = {
    schema: SQUAD_SCHEMA,
    name: squadName,
    workspace,
    squadDir,
    status: 'preparing',
    topology: 'hub-spoke',
    ...(formationName ? { formation: formationName } : {}),
    createdAt,
    updatedAt: createdAt,
    charter: charterPath,
    log: logPath,
    artifactsDir,
    seats: storedSeats,
  };
  writeJsonAtomic(manifestPath, squad);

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

  return { squad, spawnSpecs };
}

export function bindSeat({ cwd = process.cwd(), squadName, role, peerId, kickoffMessageId }) {
  validateSlug(role, 'role');
  if (!peerId || typeof peerId !== 'string' || !peerId.trim()) {
    throw new Error('Missing required --peer-id.');
  }
  const { squad, manifestPath } = loadSquadFile(cwd, squadName);
  const seat = squad.seats.find((s) => s.role === role);
  if (!seat) {
    throw new Error(`Role "${role}" not found in squad "${squadName}".`);
  }

  const now = new Date().toISOString();
  seat.peerId = peerId.trim();
  seat.state = 'active';
  seat.boundAt = now;
  if (kickoffMessageId) {
    seat.kickoffMessageId = kickoffMessageId.trim();
  }

  if (squad.seats.some((s) => s.state === 'active')) {
    squad.status = 'active';
  }
  squad.updatedAt = now;
  writeJsonAtomic(manifestPath, squad);

  fs.appendFileSync(
    squad.log,
    formatLogEntry({
      timestamp: now,
      who: 'Main',
      text: `Bound seat "${role}" (${seat.peerName}) to peer ${seat.peerId}.`,
    }),
    'utf8'
  );

  return { squad, seat };
}

export function getSquadStatus({ cwd = process.cwd(), squadName }) {
  const { squad } = loadSquadFile(cwd, squadName);
  return {
    squad,
    filesExist: {
      charter: fs.existsSync(squad.charter),
      log: fs.existsSync(squad.log),
      artifactsDir: fs.existsSync(squad.artifactsDir),
    },
  };
}

export function listSquads({ cwd = process.cwd(), all = false } = {}) {
  const squads = [];

  function collectFromWorkspaceDir(wsDir) {
    if (!fs.existsSync(wsDir)) return;
    for (const entry of fs.readdirSync(wsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'experts' || entry.name === 'formations') continue;
      const manifestPath = squadJsonPath(path.join(wsDir, entry.name));
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const squad = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        squads.push({
          name: squad.name,
          status: squad.status,
          workspace: squad.workspace,
          squadDir: squad.squadDir,
          activeSeats: squad.seats.filter((s) => s.state === 'active').length,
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
          collectFromWorkspaceDir(path.join(workspacesRoot, wsEntry.name));
        }
      }
    }
  } else {
    collectFromWorkspaceDir(getWorkspaceDir(cwd));
  }

  return squads.sort((a, b) => a.name.localeCompare(b.name));
}

export function parkSquad({ cwd = process.cwd(), squadName, note = '' }) {
  const { squad, manifestPath } = loadSquadFile(cwd, squadName);
  const now = new Date().toISOString();

  const seatsToStop = squad.seats
    .filter((s) => s.state === 'active' && s.peerId)
    .map((s) => ({
      role: s.role,
      peerName: s.peerName,
      peerId: s.peerId,
      runtime: s.runtime,
    }));

  squad.status = 'parked';
  squad.parkedAt = now;
  squad.updatedAt = now;
  writeJsonAtomic(manifestPath, squad);

  fs.appendFileSync(
    squad.log,
    formatLogEntry({
      timestamp: now,
      who: 'Main',
      text: `Parked squad "${squadName}" (${seatsToStop.length} active seat(s)).${note ? ` Note: ${note}` : ''}`,
    }),
    'utf8'
  );

  return { squad, seatsToStop };
}

export function regroupSquad({ cwd = process.cwd(), squadName, focus = '' }) {
  const { squad, manifestPath } = loadSquadFile(cwd, squadName);
  const now = new Date().toISOString();

  const seatsToWake = squad.seats
    .filter((s) => s.state === 'active' && s.peerId)
    .map((seat) => ({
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
    }));

  squad.status = 'active';
  squad.regroupedAt = now;
  squad.updatedAt = now;
  writeJsonAtomic(manifestPath, squad);

  fs.appendFileSync(
    squad.log,
    formatLogEntry({
      timestamp: now,
      who: 'Main',
      text: `Regrouping squad "${squadName}" (${seatsToWake.length} seat(s)).${focus ? ` Focus: ${focus}` : ''}`,
    }),
    'utf8'
  );

  return { squad, seatsToWake };
}

export function addSeat({ cwd = process.cwd(), squadName, expertId, role, runtime, model }) {
  const { squad, squadDir, manifestPath } = loadSquadFile(cwd, squadName);
  const expert = resolveExpert(squad.workspace, expertId);
  const usedRoles = new Set(squad.seats.map((s) => s.role));

  let resolvedRole;
  if (role) {
    validateSlug(role, 'role');
    if (usedRoles.has(role)) {
      throw new Error(`Role "${role}" already exists in squad "${squadName}". Choose a distinct --role.`);
    }
    resolvedRole = role;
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
  squad.updatedAt = now;
  writeJsonAtomic(manifestPath, squad);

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
}

export function retireSeat({ cwd = process.cwd(), squadName, role, reason = '' }) {
  validateSlug(role, 'role');
  const { squad, manifestPath } = loadSquadFile(cwd, squadName);
  const seat = squad.seats.find((s) => s.role === role);
  if (!seat) {
    throw new Error(`Role "${role}" not found in squad "${squadName}".`);
  }

  const now = new Date().toISOString();
  seat.state = 'retired';
  seat.retiredAt = now;
  if (reason) seat.retiredReason = reason;
  squad.updatedAt = now;
  writeJsonAtomic(manifestPath, squad);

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
    stopTarget: seat.peerId
      ? { role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime }
      : null,
  };
}

export function appendSquadLog({ cwd = process.cwd(), squadName, who = 'Main', text }) {
  if (!text || !String(text).trim()) {
    throw new Error('Missing required --text for log entry.');
  }
  const { squad } = loadSquadFile(cwd, squadName);
  const entry = formatLogEntry({ who, text });
  fs.appendFileSync(squad.log, entry, 'utf8');
  return { logPath: squad.log, entry: entry.trim() };
}
