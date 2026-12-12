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

function squadJsonPath(squadDir) {
  return path.join(squadDir, 'squad.json');
}

function writeJsonAtomic(filePath, value) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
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
  const expertCounts = new Map();
  for (const s of seats) {
    expertCounts.set(s.expert, (expertCounts.get(s.expert) || 0) + 1);
  }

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

  const storedSeats = resolvedSeats.map(({ _expertObj, ...rest }) => rest);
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
  delete seat.retiredAt;
  delete seat.retiredReason;
  if (kickoffMessageId) {
    seat.kickoffMessageId = kickoffMessageId.trim();
  }

  if (squad.seats.some((s) => s.state === 'active')) {
    squad.status = 'active';
  }
  squad.updatedAt = now;
  writeJsonAtomic(manifestPath, squad);
  updateCharterFile(squad);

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
  const { squad, manifestPath } = loadSquadFile(cwd, squadName);
  const now = new Date().toISOString();

  const seatsToStop = [];
  for (const seat of squad.seats) {
    if (seat.state === 'active') {
      seat.state = 'parked';
      seat.parkedAt = now;
      if (seat.peerId) {
        seatsToStop.push({
          role: seat.role,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
        });
      }
    }
  }

  const alreadyParked = squad.status === 'parked' && seatsToStop.length === 0;
  squad.status = 'parked';
  squad.parkedAt = now;
  squad.updatedAt = now;
  writeJsonAtomic(manifestPath, squad);
  updateCharterFile(squad);

  if (!alreadyParked || note) {
    fs.appendFileSync(
      squad.log,
      formatLogEntry({
        timestamp: now,
        who: 'Main',
        text: `Parked squad "${squadName}" (${seatsToStop.length} active seat(s) to stop).${note ? ` Note: ${note}` : ''}`,
      }),
      'utf8'
    );
  }

  return { squad, seatsToStop, alreadyParked };
}

export function regroupSquad({ cwd = process.cwd(), squadName, focus = '' }) {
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
      });
    }
  }

  if (seatsToWake.length > 0) {
    squad.status = 'active';
    squad.regroupedAt = now;
  } else if (pendingSeats.length > 0) {
    squad.status = 'preparing';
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
}

export function addSeat({ cwd = process.cwd(), squadName, expertId, role, runtime, model }) {
  const { squad, squadDir, manifestPath } = loadSquadFile(cwd, squadName);
  const parsed = parseSeatInput(expertId);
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
}

export function retireSeat({ cwd = process.cwd(), squadName, role, reason = '' }) {
  validateSlug(role, 'role');
  const { squad, manifestPath } = loadSquadFile(cwd, squadName);
  const seat = squad.seats.find((s) => s.role === role);
  if (!seat) {
    throw new Error(`Role "${role}" not found in squad "${squadName}".`);
  }

  if (seat.state === 'retired') {
    return { squad, seat, stopTarget: null, alreadyRetired: true };
  }

  const now = new Date().toISOString();
  const wasActive = seat.state === 'active';
  seat.state = 'retired';
  seat.retiredAt = now;
  if (reason) seat.retiredReason = reason;

  const hasLiveSeats = squad.seats.some((s) => s.state === 'active' || s.state === 'parked' || s.state === 'pending');
  if (!hasLiveSeats) {
    squad.status = 'retired';
  } else if (!squad.seats.some((s) => s.state === 'active') && squad.seats.some((s) => s.state === 'parked')) {
    squad.status = 'parked';
  }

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
    stopTarget:
      wasActive && seat.peerId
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
