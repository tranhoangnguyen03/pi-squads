import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveExpert, resolveGuideFile } from './experts.mjs';
import { resolveFormation, validateFormation } from './formations.mjs';
import { withFileLock, writeJsonAtomic } from './locks.mjs';
import { normalizeArea, queryProjectMemory, recordLessons, recordLooseEnds } from './memory.mjs';
import { detectMustRuleConflicts, loadHousePlaybook } from './playbook.mjs';
import {
  canonicalizeWorkspace,
  captureCheckoutEvidence,
  getSquadDir,
  getSquadsHome,
  getWorkspaceSquadsDir,
  resolveProjectIdentity,
  validateSlug,
} from './paths.mjs';
import {
  formatLogEntry,
  renderCharter,
  renderCheckpointMarkdown,
  renderCloseoutMarkdown,
  renderFrozenSeatBrief,
  renderKickoffMessage,
  renderMemberNotebook,
  renderRegroupMessage,
  renderReplacementBrief,
  syncCharterRoster,
} from './render.mjs';

const SQUAD_SCHEMA = 2;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function squadJsonPath(squadDir) {
  return path.join(squadDir, 'squad.json');
}

function withSquadLock(squadDir, fn) {
  const lockDir = path.join(path.dirname(squadDir), '.locks', path.basename(squadDir));
  return withFileLock(lockDir, fn);
}

/**
 * Shared cross-checkout window-claim lock so two concurrent commands in different
 * squads or different Git worktrees cannot simultaneously claim the same peer UUID.
 */
function withPeerClaimLock(fn, env = process.env) {
  const lockDir = path.join(getSquadsHome(env), '.locks', 'peer-claims');
  return withFileLock(lockDir, fn);
}

export function computeSquadStatus(seats, squad = null) {
  if (squad?.closeout) {
    if (squad.closeout.closureState === 'complete') return 'finished';
    if (squad.closeout.closureState === 'incomplete') return 'closeout_incomplete';
  }
  if (seats.some((s) => s.state === 'active')) return 'active';
  if (seats.some((s) => s.state === 'parked')) return 'parked';
  if (seats.some((s) => s.state === 'pending')) return 'preparing';
  if (seats.some((s) => s.state === 'retiring')) return 'retiring';
  return 'retired';
}

export function readGoalFromCharter(charterPath) {
  if (!charterPath || !fs.existsSync(charterPath)) return '';
  try {
    const raw = fs.readFileSync(charterPath, 'utf8').replace(/\r\n/g, '\n');
    const match = /^##\s+Goal\s*\n+([^\n]+)/m.exec(raw);
    if (!match) return '';
    const line = match[1].trim();
    if (line.startsWith('_Describe the shared mission')) return '';
    return line;
  } catch {
    return '';
  }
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
      `Squad "${squadName}" was not found for checkout "${canonicalizeWorkspace(cwd)}". Run "pi-squads list --all" to see saved squads.`
    );
  }
  const squad = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return { squad, squadDir, manifestPath };
}

function assertSquadMutable(squad, action) {
  if (squad.status === 'finished' || squad.closeout?.closureState === 'complete') {
    throw new Error(
      `Squad "${squad.name}" is finished (archived read-only) and cannot "${action}". Prepare a new squad to continue work.`
    );
  }
  if (squad.status === 'closeout_incomplete' || squad.closeout?.closureState === 'incomplete') {
    throw new Error(
      `Squad "${squad.name}" has a sealed closeout in progress (closeout_incomplete) and cannot "${action}". Finish closing remaining windows with "finish" / "finish-confirm" first.`
    );
  }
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

/**
 * Scan ALL non-retired seats across ALL squads & checkouts (both active AND parked!)
 * to find any conflicting claim on `peerId`.
 */
export function findConflictingPeerClaim(peerId, currentSquadDir, currentRole, env = process.env) {
  const cleanId = String(peerId || '').trim().toLowerCase();
  if (!cleanId) return null;
  const workspacesRoot = path.join(getSquadsHome(env), 'workspaces');
  if (!fs.existsSync(workspacesRoot)) return null;

  for (const wsEntry of fs.readdirSync(workspacesRoot, { withFileTypes: true })) {
    if (!wsEntry.isDirectory()) continue;
    const squadsDir = path.join(workspacesRoot, wsEntry.name, 'squads');
    if (!fs.existsSync(squadsDir)) continue;
    for (const sqEntry of fs.readdirSync(squadsDir, { withFileTypes: true })) {
      if (!sqEntry.isDirectory()) continue;
      const candidateDir = path.join(squadsDir, sqEntry.name);
      const manifestPath = squadJsonPath(candidateDir);
      if (!fs.existsSync(manifestPath)) continue;
      let other;
      try {
        other = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch (err) {
        throw new Error(
          `Cannot verify cross-squad window claims because "${manifestPath}" is unreadable (${err instanceof Error ? err.message : String(err)}). Fix or remove the corrupted manifest first.`
        );
      }
      if (other.status === 'finished' || other.closeout?.closureState === 'complete') continue;
      for (const s of other.seats || []) {
        if (candidateDir === currentSquadDir && s.role === currentRole) continue;
        if (s.state !== 'retired' && s.state !== 'closed' && s.peerId?.toLowerCase() === cleanId) {
          return {
            squadName: other.name,
            squadDir: candidateDir,
            workspace: other.workspace,
            squadStatus: other.status,
            role: s.role,
            seatState: s.state,
          };
        }
      }
    }
  }
  return null;
}

/**
 * Separate App & Model Launch Priority + Cross-App Compatibility Guard (Part 3):
 *   Per-seat CLI -> Launch-wide CLI -> Preset seat -> Project override -> Global/Starter specialist -> Default.
 * If the final runtime differs from the runtime where an inherited model was defined (and the user did not
 * pass an explicit CLI --model), drop the incompatible inherited model and report a clear note.
 */
function resolveSeatRuntimeAndModel({
  role,
  req = {},
  expert,
  perSeatRuntime,
  launchRuntime,
  perSeatModel,
  launchModel,
}) {
  const runtime = normalizeRuntime(
    perSeatRuntime ?? launchRuntime ?? req.runtime ?? expert.overrideRuntime ?? expert.runtime ?? 'pi',
    `seat "${role}"`
  );

  let model;
  let modelDefinedForRuntime;
  let explicitCliModel = false;

  if (perSeatModel) {
    model = perSeatModel;
    explicitCliModel = true;
  } else if (launchModel) {
    model = launchModel;
    if (launchRuntime && perSeatRuntime && perSeatRuntime !== launchRuntime) {
      modelDefinedForRuntime = launchRuntime;
      explicitCliModel = false;
    } else {
      explicitCliModel = true;
    }
  } else if (req.model) {
    model = req.model;
    modelDefinedForRuntime = req.runtime || expert.runtime;
  } else if (expert.overrideModel) {
    model = expert.overrideModel;
    modelDefinedForRuntime = expert.modelDefinedForRuntime || expert.overrideRuntime || expert.runtime;
  } else if (expert.model) {
    model = expert.model;
    modelDefinedForRuntime = expert.modelDefinedForRuntime || expert.runtime;
  }

  let compatibilityNote = null;
  if (model && !explicitCliModel && modelDefinedForRuntime && modelDefinedForRuntime !== runtime) {
    compatibilityNote = `Dropped inherited model "${model}" (defined for ${modelDefinedForRuntime}) on seat "${role}" because runtime switched to ${runtime}.`;
    model = undefined;
  }

  return { runtime, model, compatibilityNote };
}

/**
 * Copy any linked on-demand deeper guides into an immutable per-seat folder
 * (`<squadDir>/guides/<role>/<uniqueFileName>`) so adding a later seat or editing
 * a global guide never mutates a running seat's frozen guide snapshots.
 */
function snapshotSeatGuides(expert, role, workspace, squadDir, { dryRun = false, env = process.env } = {}) {
  const rawRefs = [...(expert.refs || []), ...(expert.sections?.guides || [])];
  const copiedGuides = [];
  const unresolvedGuides = [];
  const copiedPathBySource = new Map();
  const usedFileNames = new Set();
  const guidesDestDir = path.join(squadDir, 'guides', role);

  for (const rawRef of rawRefs) {
    const resolved = resolveGuideFile(rawRef, workspace, env);
    if (!resolved) {
      unresolvedGuides.push(String(rawRef));
      continue;
    }
    let copiedPath = copiedPathBySource.get(resolved.sourcePath);
    if (!copiedPath) {
      let destName = resolved.fileName;
      if (usedFileNames.has(destName.toLowerCase())) {
        const shortHash = crypto.createHash('sha256').update(resolved.sourcePath).digest('hex').slice(0, 6);
        destName = `${shortHash}-${resolved.fileName}`;
      }
      usedFileNames.add(destName.toLowerCase());

      copiedPath = path.join(guidesDestDir, destName);
      if (!dryRun) {
        fs.mkdirSync(guidesDestDir, { recursive: true });
        fs.copyFileSync(resolved.sourcePath, copiedPath);
      }
      copiedPathBySource.set(resolved.sourcePath, copiedPath);
    }
    copiedGuides.push({
      label: resolved.label,
      originalRef: rawRef,
      sourcePath: resolved.sourcePath,
      copiedPath,
    });
  }
  return { copiedGuides, unresolvedGuides };
}

export function prepareSquad({
  cwd = process.cwd(),
  squadName,
  expertSpecs = [],
  formationName,
  goal = '',
  doneWhen = '',
  outOfBounds = '',
  area = 'general',
  runtimeOverrides = {},
  modelOverrides = {},
  dryRun = false,
  env = process.env,
}) {
  validateSlug(squadName, 'squad name');
  const workspace = canonicalizeWorkspace(cwd);
  const projectIdentity = resolveProjectIdentity(workspace, env);
  const cleanArea = normalizeArea(area);
  const squadDir = getSquadDir(workspace, squadName, env);

  const buildPlan = () => {
    const manifestPath = squadJsonPath(squadDir);
    let existingMissionId = null;
    if (fs.existsSync(manifestPath)) {
      const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const allPending =
        existing.status !== 'finished' &&
        !existing.closeout &&
        Array.isArray(existing.seats) &&
        existing.seats.every((s) => s.state === 'pending' && !s.peerId);
      if (!allPending) {
        throw new Error(
          `Squad "${squadName}" already exists for checkout "${workspace}" (${squadDir}) with bound or closed seats. Use "regroup", "add", or choose a new squad name.`
        );
      }
      existingMissionId = existing.missionId || null;
    }

    let requestedSeats = [];
    if (formationName) {
      const formation = resolveFormation(workspace, formationName, { env });
      // Stop-on-retired / missing launch guard for Team Presets
      const formCheck = validateFormation(workspace, formation, { env });
      if (!formCheck.ok) {
        throw new Error(
          `Cannot launch formation "${formationName}": ${formCheck.issues.join(' ')} Restore or replace the specialist before launching.`
        );
      }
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
      const expert = resolveExpert(workspace, req.expert, { allowRetired: false, env });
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

    const housePlaybook = loadHousePlaybook(env);
    const playbookConflicts = detectMustRuleConflicts(housePlaybook.mustRules, { goal, doneWhen, outOfBounds });
    const modelCompatibilityNotes = [];

    const resolvedSeats = draftSeats.map(({ req, expert, role }) => {
      const { runtime, model, compatibilityNote } = resolveSeatRuntimeAndModel({
        role,
        req,
        expert,
        perSeatRuntime: runtimeByRole.get(role),
        launchRuntime: runtimeOverrides['*'],
        perSeatModel: modelByRole.get(role),
        launchModel: modelOverrides['*'],
      });
      if (compatibilityNote) modelCompatibilityNotes.push(compatibilityNote);
      const peerName = `${squadName}.${role}`;
      const notesPath = path.join(squadDir, 'members', `${role}.md`);
      const frozenBriefPath = path.join(squadDir, 'members', `${role}.brief.md`);

      return {
        role,
        expert: expert.id,
        expertTitle: expert.title,
        runtime,
        ...(model ? { model } : {}),
        peerName,
        peerId: null,
        cwd: workspace,
        briefPath: notesPath, // backward-compatible alias to personal notebook
        notesPath,
        frozenBriefPath,
        kickoffMessageId: null,
        state: 'pending',
        _expertObj: expert,
      };
    });

    const createdAt = new Date().toISOString();
    const missionId = existingMissionId || crypto.randomUUID();
    const charterPath = path.join(squadDir, 'CHARTER.md');
    const logPath = path.join(squadDir, 'log.md');
    const artifactsDir = path.join(squadDir, 'artifacts');
    const membersDir = path.join(squadDir, 'members');
    const checkoutEvidence = captureCheckoutEvidence(workspace);

    // Pull bounded Per-Project Memory (Part 5) for this project & area
    const memoryBrief = queryProjectMemory({ cwd: workspace, area: cleanArea, env });

    const storedSeats = resolvedSeats.map(({ _expertObj, ...rest }) => rest);
    const squad = {
      schema: SQUAD_SCHEMA,
      missionId,
      name: squadName,
      workspace,
      checkoutKey: projectIdentity.checkoutKey,
      projectKey: projectIdentity.projectKey,
      area: cleanArea,
      squadDir,
      status: computeSquadStatus(storedSeats),
      topology: 'hub-spoke',
      ...(formationName ? { formation: formationName } : {}),
      ...(goal ? { goal } : {}),
      ...(doneWhen ? { doneWhen } : {}),
      ...(outOfBounds ? { outOfBounds } : {}),
      launchCheckout: checkoutEvidence,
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
      notesPath: seat.notesPath,
      frozenBriefPath: seat.frozenBriefPath,
      kickoffText: renderKickoffMessage({
        squadName,
        seat,
        charterPath,
        logPath,
        artifactsDir,
      }),
    }));

    if (dryRun) {
      return { dryRun: true, squad, spawnSpecs, memoryBrief, playbookConflicts, modelCompatibilityNotes };
    }

    const isRePrepare = fs.existsSync(manifestPath);
    fs.mkdirSync(membersDir, { recursive: true });
    fs.mkdirSync(artifactsDir, { recursive: true });

    // Remove only stale member files for roles dropped during re-prepare; preserve artifacts, log, and charter edits
    if (isRePrepare) {
      const nextRoleFiles = new Set([
        ...resolvedSeats.map((s) => `${s.role}.md`),
        ...resolvedSeats.map((s) => `${s.role}.brief.md`),
      ]);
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
          missionId,
          workspace,
          projectKey: projectIdentity.projectKey,
          area: cleanArea,
          goal,
          doneWhen,
          outOfBounds,
          seats: resolvedSeats,
          createdAt,
          logPath,
          artifactsDir,
        }),
        'utf8'
      );
    }

    // Resolve once, freeze once: copy on-demand guides per seat and write immutable frozen brief separately from personal notebook
    const copiedGuidesByRole = {};
    const unresolvedGuidesByRole = {};
    for (const seat of resolvedSeats) {
      const { copiedGuides, unresolvedGuides } = snapshotSeatGuides(seat._expertObj, seat.role, workspace, squadDir, {
        dryRun: false,
        env,
      });
      if (copiedGuides.length) copiedGuidesByRole[seat.role] = copiedGuides;
      if (unresolvedGuides.length) unresolvedGuidesByRole[seat.role] = unresolvedGuides;
      fs.writeFileSync(
        seat.frozenBriefPath,
        renderFrozenSeatBrief({
          squadName,
          missionId,
          workspace,
          seat,
          expert: seat._expertObj,
          charterPath,
          logPath,
          artifactsDir,
          goal,
          doneWhen,
          outOfBounds,
          housePlaybook,
          copiedGuides,
          unresolvedGuides,
          frozenAt: createdAt,
        }),
        'utf8'
      );
      if (!isRePrepare || !fs.existsSync(seat.notesPath)) {
        fs.writeFileSync(
          seat.notesPath,
          renderMemberNotebook({
            squadName,
            workspace,
            seat,
            expert: seat._expertObj,
            frozenBriefPath: seat.frozenBriefPath,
            charterPath,
            logPath,
            artifactsDir,
          }),
          'utf8'
        );
      }
    }

    const logEntry = formatLogEntry({
      timestamp: createdAt,
      who: 'Main',
      text: `${isRePrepare ? 'Re-prepared' : 'Prepared'} squad "${squadName}" (mission ${missionId.slice(0, 8)}, area: ${cleanArea}) with seats: ${resolvedSeats.map((s) => `${s.role} (${s.expert}/${s.runtime})`).join(', ')}.${goal ? ` Goal: ${goal}` : ''}`,
    });
    if (isRePrepare && fs.existsSync(logPath)) {
      fs.appendFileSync(logPath, logEntry, 'utf8');
    } else {
      const initialLog = `# Squad Log — ${squadName}\n\n> Append-only bulletin board. Add dated one-liners at the bottom; never rewrite past lines.\n\n${logEntry}`;
      fs.writeFileSync(logPath, initialLog, 'utf8');
    }
    writeJsonAtomic(manifestPath, squad);

    return {
      dryRun: false,
      squad,
      spawnSpecs,
      memoryBrief,
      playbookConflicts,
      modelCompatibilityNotes,
      copiedGuidesByRole,
      unresolvedGuidesByRole,
    };
  };

  return dryRun ? buildPlan() : withSquadLock(squadDir, buildPlan);
}

export function bindSeats({ cwd = process.cwd(), squadName, bindings, env = process.env }) {
  if (!Array.isArray(bindings) || bindings.length === 0) {
    throw new Error('Provide at least one seat binding (--role <role> --peer-id <uuid> or <role>=<uuid>).');
  }
  const squadDir = getSquadDir(cwd, squadName, env);
  // Acquire shared cross-checkout peer-claim lock BEFORE squad lock so two squads/checkouts
  // can never race to claim the exact same peer UUID.
  return withPeerClaimLock(
    () =>
      withSquadLock(squadDir, () => {
        const { squad, manifestPath } = loadSquadFile(cwd, squadName);
        assertSquadMutable(squad, 'bind seats');
        const now = new Date().toISOString();
        const bound = [];
        const seenRoles = new Set();
        const seenPeerIds = new Set();

        for (const item of bindings) {
          const role = validateSlug(item.role, 'role');
          if (seenRoles.has(role)) {
            throw new Error(`Duplicate role "${role}" in bind call. Specify each role at most once.`);
          }
          seenRoles.add(role);
          const peerId = validateUuid(item.peerId, 'peer-id');
          if (seenPeerIds.has(peerId)) {
            throw new Error(`Peer UUID "${peerId}" is already bound in this bind call.`);
          }
          seenPeerIds.add(peerId);

          const seat = squad.seats.find((s) => s.role === role);
          if (!seat) {
            throw new Error(`Role "${role}" not found in squad "${squadName}".`);
          }
          if (seat.state === 'retiring') {
            throw new Error(
              `Seat "${role}" is currently retiring (awaiting stop of ${seat.peerId}). Record "receipts ${squadName} --op retire ${role}=closed" before rebinding.`
            );
          }
          const duplicateInSquad = squad.seats.find(
            (s) => s.role !== role && s.state !== 'retired' && s.state !== 'closed' && s.peerId === peerId
          );
          if (duplicateInSquad) {
            throw new Error(
              `Peer UUID "${peerId}" is already bound to seat "${duplicateInSquad.role}" in squad "${squadName}".`
            );
          }

          // Cross-squad & cross-checkout claim guard across ALL non-retired teams (active AND parked!)
          const conflict = findConflictingPeerClaim(peerId, squadDir, role, env);
          if (conflict) {
            throw new Error(
              `Peer UUID "${peerId}" is already claimed by seat "${conflict.role}" (${conflict.seatState}) in squad "${conflict.squadName}" (${conflict.workspace}). Retire or finish that seat first before binding it here.`
            );
          }

          seat.peerId = peerId;
          seat.state = 'active';
          seat.windowDisposition = 'online';
          seat.boundAt = now;
          delete seat.retiredAt;
          delete seat.retiredReason;
          if (item.kickoffMessageId) {
            seat.kickoffMessageId = String(item.kickoffMessageId).trim();
          }
          bound.push(seat);
        }

        squad.status = computeSquadStatus(squad.seats, squad);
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
      }),
    env
  );
}

export function bindSeat({ cwd = process.cwd(), squadName, role, peerId, kickoffMessageId, env = process.env }) {
  return bindSeats({ cwd, squadName, bindings: [{ role, peerId, kickoffMessageId }], env });
}

/**
 * Shared live-window & work-status reconciliation (used identically by CLI `status`,
 * `planFinish`, and Dashboard `admin`).
 * Never confuses "discovery failed / unknown" with "missing" or "closed".
 */
export function reconcileSquadStatus({ squad, windowsInfo = null, callerId = null }) {
  const discoveryFailed = Boolean(
    windowsInfo && (!windowsInfo.available || windowsInfo.error)
  );
  const peerById = new Map();
  if (windowsInfo && !discoveryFailed && Array.isArray(windowsInfo.peers)) {
    for (const p of windowsInfo.peers) {
      if (p?.id) peerById.set(String(p.id).toLowerCase(), p);
    }
  }

  const reconciledSeats = (squad.seats || []).map((seat) => {
    const peerId = seat.peerId ? String(seat.peerId).toLowerCase() : null;
    if (seat.state === 'retired' || seat.state === 'closed') {
      return { ...seat, liveState: seat.state, livePeer: null, ownerMismatch: false, busy: false };
    }
    if (!peerId) {
      return { ...seat, liveState: 'unbound', livePeer: null, ownerMismatch: false, busy: false };
    }
    if (!windowsInfo || discoveryFailed) {
      return {
        ...seat,
        liveState: 'unknown',
        livePeer: null,
        ownerMismatch: false,
        busy: false,
        discoveryError: windowsInfo?.error || (!windowsInfo ? null : 'pi-comms unavailable'),
      };
    }

    const live = peerById.get(peerId);
    if (!live) {
      return {
        ...seat,
        liveState: windowsInfo.brokerOnline ? 'missing' : 'unknown',
        livePeer: null,
        ownerMismatch: false,
        busy: false,
      };
    }

    const activityKnown = live.busy !== undefined || Boolean(live.activity);
    const busy = Boolean(live.busy || live.activity === 'working' || live.activity === 'busy');
    if (live.status === 'online') {
      if (live.ownership === 'orphan' || live.ownerAlive === false) {
        return {
          ...seat,
          liveState: 'online_orphan',
          livePeer: live,
          ownerName: live.ownerName || null,
          ownerMismatch: true,
          busy,
          activityKnown,
        };
      }
      // Only treat as foreign-owned when we actually know callerId (without --caller-id, pi-comms marks all owned windows as "other").
      const isForeign = Boolean(
        callerId &&
          (live.ownership === 'other' || (live.ownerId && live.ownerId !== callerId && live.ownership !== 'mine'))
      );
      if (isForeign) {
        return {
          ...seat,
          liveState: 'online_other',
          livePeer: live,
          ownerName: live.ownerName || live.ownerId || 'another chat',
          ownerMismatch: true,
          busy,
          activityKnown,
        };
      }
      if (!callerId && live.ownership !== 'mine') {
        return {
          ...seat,
          liveState: 'online_open',
          livePeer: live,
          ownerName: live.ownerName || null,
          ownerMismatch: false,
          busy,
          activityKnown,
        };
      }
      return {
        ...seat,
        liveState: 'online_mine',
        livePeer: live,
        ownerName: live.ownerName || null,
        ownerMismatch: false,
        busy,
        activityKnown,
      };
    }

    // pi-comms v0.6.1 emits status:"offline" + managed:true when a managed terminal is still running but disconnected.
    if (live.status === 'disconnected' || (live.status === 'offline' && Boolean(live.managed))) {
      return { ...seat, liveState: 'disconnected', livePeer: live, ownerMismatch: false, busy: false, activityKnown: false };
    }
    if (live.status === 'offline' && !live.managed) {
      return { ...seat, liveState: 'saved_offline', livePeer: live, ownerMismatch: false, busy: false, activityKnown: false };
    }
    return { ...seat, liveState: 'unknown', livePeer: live, ownerMismatch: false, busy: false, activityKnown: false };
  });

  const activeBound = reconciledSeats.filter((s) => s.state !== 'retired' && s.state !== 'closed' && s.peerId);
  const exceptions = [];
  let onlineMine = 0;
  let onlineOpen = 0;
  let busyCount = 0;
  for (const s of activeBound) {
    if (s.liveState === 'online_mine') {
      onlineMine += 1;
      if (s.busy) {
        busyCount += 1;
        exceptions.push(`${s.role}: still working`);
      }
    } else if (s.liveState === 'online_open') {
      onlineOpen += 1;
      if (s.busy) {
        busyCount += 1;
        exceptions.push(`${s.role}: still working`);
      }
    } else if (s.liveState === 'online_other') {
      exceptions.push(`${s.role}: owned by ${s.ownerName} (Take over needed)`);
    } else if (s.liveState === 'online_orphan') {
      exceptions.push(`${s.role}: open with no active boss (Take over needed)`);
    } else if (s.liveState === 'saved_offline') {
      if (s.state === 'active') exceptions.push(`${s.role}: closed (saved offline, wakeable)`);
    } else if (s.liveState === 'disconnected') {
      exceptions.push(`${s.role}: running but disconnected`);
    } else if (s.liveState === 'missing') {
      exceptions.push(`${s.role}: window record missing`);
    } else if (s.liveState === 'unknown') {
      exceptions.push(`${s.role}: live status unknown`);
    }
  }

  let windowSummary;
  if (squad.status === 'finished') {
    windowSummary = 'Finished (archived read-only)';
  } else if (squad.status === 'closeout_incomplete') {
    const remaining = (squad.closeout?.seatDispositions || []).filter(isPendingCloseoutDisposition);
    windowSummary = `Closeout incomplete — ${remaining.length} window(s) still need verified closure`;
  } else if (activeBound.length === 0) {
    const pending = reconciledSeats.filter((s) => s.state === 'pending').length;
    windowSummary = pending > 0 ? `${pending} seat(s) waiting to open` : 'No active windows';
  } else if (exceptions.length === 0 && onlineMine === activeBound.length) {
    windowSummary = `All ${onlineMine} open, yours`;
  } else if (exceptions.length === 0 && onlineMine + onlineOpen === activeBound.length) {
    windowSummary = `All ${onlineMine + onlineOpen} open`;
  } else if (exceptions.length === 0 && squad.status === 'parked') {
    windowSummary = `Paused (${activeBound.length} saved offline)`;
  } else {
    windowSummary = exceptions.join(' · ');
  }

  const latestCp = squad.latestCheckpoint || null;
  const currentGoal = readGoalFromCharter(squad.charter) || squad.goal || '';
  const workParts = [];
  if (squad.status === 'finished') {
    const ev = squad.closeout?.checkoutEvidence;
    const rev = ev?.isGit ? ` (${ev.branch || 'HEAD'}@${ev.commit || 'unborn'}${ev.dirty === true ? ', dirty' : ev.dirty === false ? ', clean' : ', dirty: unknown'})` : '';
    workParts.push(`Outcome: ${squad.closeout?.workOutcome || 'unverified'}${rev}`);
  } else if (squad.status === 'closeout_incomplete') {
    workParts.push(`Closeout sealed (${squad.closeout?.workOutcome || 'unverified'}) — awaiting window closure`);
  } else if (latestCp) {
    const ev = latestCp.checkoutEvidence;
    const rev = ev?.isGit ? ` [${ev.branch || 'HEAD'}@${ev.commit || 'unborn'}${ev.dirty === true ? ', dirty' : ev.dirty === false ? '' : ', dirty: unknown'}]` : '';
    workParts.push(`Checkpoint ${latestCp.checkpointId}${rev}: ${latestCp.summary || 'saved'}`);
  } else if (currentGoal) {
    workParts.push(`Goal: ${currentGoal}`);
  } else {
    workParts.push('No checkpoint or goal summary yet');
  }
  if (busyCount > 0) {
    workParts.push(`${busyCount} seat(s) currently working (unconfirmed)`);
  }

  return {
    seats: reconciledSeats,
    goal: currentGoal,
    windowSummary,
    workSummary: workParts.join(' · '),
    exceptions,
    discoveryFailed,
  };
}

export function getSquadStatus({ cwd = process.cwd(), squadName, windowsInfo = null, callerId = null }) {
  const { squad } = loadSquadFile(cwd, squadName);
  const reconciled = reconcileSquadStatus({ squad, windowsInfo, callerId });
  const seats = reconciled.seats.map((seat) => ({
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
    windowSummary: reconciled.windowSummary,
    workSummary: reconciled.workSummary,
    exceptions: reconciled.exceptions,
    filesExist: {
      charter: fs.existsSync(squad.charter),
      log: fs.existsSync(squad.log),
      artifactsDir: fs.existsSync(squad.artifactsDir),
    },
  };
}

export function listSquads({ cwd = process.cwd(), all = false, env = process.env } = {}) {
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
          missionId: squad.missionId || null,
          name: squad.name,
          status: squad.status,
          workspace: squad.workspace,
          projectKey: squad.projectKey || null,
          area: squad.area || 'general',
          squadDir: squad.squadDir,
          activeSeats: squad.seats.filter((s) => s.state === 'active').length,
          parkedSeats: squad.seats.filter((s) => s.state === 'parked').length,
          totalSeats: squad.seats.length,
          latestCheckpoint: squad.latestCheckpoint || null,
          closeout: squad.closeout
            ? {
                closeoutId: squad.closeout.closeoutId,
                workOutcome: squad.closeout.workOutcome,
                closureState: squad.closeout.closureState,
                sealedAt: squad.closeout.sealedAt,
              }
            : null,
          updatedAt: squad.updatedAt || squad.createdAt,
        });
      } catch {
        // Ignore malformed entries during listing
      }
    }
  }

  if (all) {
    const workspacesRoot = path.join(getSquadsHome(env), 'workspaces');
    if (fs.existsSync(workspacesRoot)) {
      for (const wsEntry of fs.readdirSync(workspacesRoot, { withFileTypes: true })) {
        if (wsEntry.isDirectory()) {
          collectFromSquadsDir(path.join(workspacesRoot, wsEntry.name, 'squads'));
        }
      }
    }
  } else {
    collectFromSquadsDir(getWorkspaceSquadsDir(cwd, env));
  }

  return squads.sort((a, b) => a.name.localeCompare(b.name));
}

export function parkSquad({
  cwd = process.cwd(),
  squadName,
  note = '',
  planOnly = true,
  windowsInfo = null,
  callerId = null,
  env = process.env,
}) {
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    assertSquadMutable(squad, 'park');
    const now = new Date().toISOString();
    const reconciled = windowsInfo ? reconcileSquadStatus({ squad, windowsInfo, callerId }) : null;
    const liveByRole = new Map((reconciled?.seats || []).map((s) => [s.role, s]));

    const seatsToStop = [];
    const alreadyClosedSeats = [];
    const skippedSharedSeats = [];
    const foreignSeats = [];
    let manifestDirty = false;

    for (const seat of squad.seats) {
      if (seat.state === 'retired' || seat.state === 'closed' || seat.state === 'retiring' || !seat.peerId) continue;

      const conflict = findConflictingPeerClaim(seat.peerId, squadDir, seat.role, env);
      if (conflict) {
        skippedSharedSeats.push({ role: seat.role, peerId: seat.peerId, sharedWith: conflict });
        continue;
      }

      const live = liveByRole.get(seat.role);
      if (live && (live.liveState === 'online_other' || live.liveState === 'online_orphan')) {
        foreignSeats.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime, ownerName: live.ownerName || null });
        continue;
      }
      if (live && live.liveState === 'saved_offline') {
        if (seat.state !== 'parked' || seat.windowDisposition !== 'already_closed') {
          seat.state = 'parked';
          seat.windowDisposition = 'already_closed';
          seat.parkedAt = seat.parkedAt || now;
          delete seat.lastReceiptError;
          manifestDirty = true;
        }
        alreadyClosedSeats.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime });
        continue;
      }

      const alreadyVerifiedParked =
        seat.state === 'parked' &&
        (seat.windowDisposition === 'closed' || seat.windowDisposition === 'already_closed') &&
        (!live || live.liveState === 'saved_offline' || live.liveState === 'unknown');
      if (alreadyVerifiedParked) {
        alreadyClosedSeats.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime });
        continue;
      }

      if (seat.windowDisposition !== 'pending_stop') {
        seat.windowDisposition = 'pending_stop';
        manifestDirty = true;
      }
      seatsToStop.push({
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
      });
    }

    const alreadyParked = seatsToStop.length === 0 && alreadyClosedSeats.length > 0;
    if (manifestDirty || note) {
      squad.status = computeSquadStatus(squad.seats, squad);
      if (squad.status === 'parked') {
        squad.parkedAt = now;
      }
      squad.updatedAt = now;
      writeJsonAtomic(manifestPath, squad);
      updateCharterFile(squad);
      if (note) {
        fs.appendFileSync(
          squad.log,
          formatLogEntry({
            timestamp: now,
            who: 'Main',
            text: `Park planned for "${squadName}" (${seatsToStop.length} seat(s) to stop${skippedSharedSeats.length ? `, ${skippedSharedSeats.length} shared seat(s) left running` : ''}). Note: ${note}`,
          }),
          'utf8'
        );
      }
    }

    return {
      planOnly: Boolean(planOnly),
      squad,
      seatsToStop,
      alreadyClosedSeats,
      skippedSharedSeats,
      foreignSeats,
      alreadyParked,
    };
  });
}

export function regroupSquad({
  cwd = process.cwd(),
  squadName,
  focus = '',
  planOnly = true,
  windowsInfo = null,
  callerId = null,
  env = process.env,
}) {
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    assertSquadMutable(squad, 'regroup');
    const now = new Date().toISOString();
    const reconciled = windowsInfo ? reconcileSquadStatus({ squad, windowsInfo, callerId }) : null;
    const liveByRole = new Map((reconciled?.seats || []).map((s) => [s.role, s]));

    const seatsToWake = [];
    const alreadyOnlineSeats = [];
    const foreignSeats = [];
    const pendingSeats = [];
    const latestCheckpointPath = squad.latestCheckpoint?.filePath || null;
    let manifestDirty = false;

    for (const seat of squad.seats) {
      if (seat.state === 'retired' || seat.state === 'closed' || seat.state === 'retiring') continue;
      if (!seat.peerId || seat.state === 'pending') {
        pendingSeats.push({
          role: seat.role,
          expert: seat.expert,
          runtime: seat.runtime,
          peerName: seat.peerName,
          cwd: seat.cwd,
          ...(seat.model ? { model: seat.model } : {}),
          briefPath: seat.briefPath,
          frozenBriefPath: seat.frozenBriefPath || seat.briefPath,
          kickoffText: renderKickoffMessage({
            squadName,
            seat,
            charterPath: squad.charter,
            logPath: squad.log,
            artifactsDir: squad.artifactsDir,
          }),
        });
        continue;
      }

      const live = liveByRole.get(seat.role);
      if (live && (live.liveState === 'online_other' || live.liveState === 'online_orphan')) {
        foreignSeats.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime, ownerName: live.ownerName || null });
        continue;
      }
      const liveIsOnline = live && (live.liveState === 'online_mine' || live.liveState === 'online_open');
      const liveNeedsWake = live && (live.liveState === 'saved_offline' || live.liveState === 'missing' || live.liveState === 'disconnected');
      const savedNeedsWake =
        seat.state === 'parked' ||
        seat.windowDisposition === 'wake_failed' ||
        seat.windowDisposition === 'unknown' ||
        seat.windowDisposition === 'pending_wake';

      if (liveIsOnline && !savedNeedsWake) {
        alreadyOnlineSeats.push({
          role: seat.role,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          reminderText: renderRegroupMessage({
            squadName,
            seat,
            charterPath: squad.charter,
            focus,
            latestCheckpointPath,
          }),
        });
        continue;
      }

      if (liveIsOnline && seat.state === 'parked') {
        seat.state = 'active';
        seat.windowDisposition = 'online';
        delete seat.lastReceiptError;
        manifestDirty = true;
        alreadyOnlineSeats.push({
          role: seat.role,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          reminderText: renderRegroupMessage({
            squadName,
            seat,
            charterPath: squad.charter,
            focus,
            latestCheckpointPath,
          }),
        });
        continue;
      }

      if (liveNeedsWake || savedNeedsWake || !live) {
        if (seat.windowDisposition !== 'pending_wake') {
          seat.windowDisposition = 'pending_wake';
          manifestDirty = true;
        }
        seatsToWake.push({
          role: seat.role,
          expert: seat.expert,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          cwd: seat.cwd,
          ...(seat.model ? { model: seat.model } : {}),
          briefPath: seat.briefPath,
          frozenBriefPath: seat.frozenBriefPath || seat.briefPath,
          reminderText: renderRegroupMessage({
            squadName,
            seat,
            charterPath: squad.charter,
            focus,
            latestCheckpointPath,
          }),
        });
      }
    }

    if (manifestDirty || focus) {
      squad.status = computeSquadStatus(squad.seats, squad);
      squad.updatedAt = now;
      writeJsonAtomic(manifestPath, squad);
      updateCharterFile(squad);
      if (focus) {
        fs.appendFileSync(
          squad.log,
          formatLogEntry({
            timestamp: now,
            who: 'Main',
            text: `Regroup planned for "${squadName}" (${seatsToWake.length} seat(s) to wake, ${alreadyOnlineSeats.length} already online). Focus: ${focus}`,
          }),
          'utf8'
        );
      }
    }

    return {
      planOnly: Boolean(planOnly),
      squad,
      seatsToWake,
      alreadyOnlineSeats,
      foreignSeats,
      pendingSeats,
    };
  });
}

/**
 * Receipt-verified confirmation for Park, Regroup, or Retire (so seat state reflects
 * observed window stop/wake results, never optimistic plans).
 */
export function recordSeatReceipts({ cwd = process.cwd(), squadName, operation, receipts = [], env = process.env }) {
  if (operation !== 'park' && operation !== 'regroup' && operation !== 'retire') {
    throw new Error(`Invalid receipt operation "${operation}". Expected "park", "regroup", or "retire".`);
  }
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    assertSquadMutable(squad, 'record receipts');
    const now = new Date().toISOString();
    const updated = [];

    for (const r of receipts) {
      const cleanPeerId = r.peerId ? String(r.peerId).trim().toLowerCase() : null;
      const seat = r.role
        ? squad.seats.find((s) => s.role === r.role)
        : cleanPeerId
          ? squad.seats.find((s) => s.peerId === cleanPeerId)
          : null;
      if (!seat) continue;
      if (cleanPeerId && seat.peerId !== cleanPeerId) {
        throw new Error(
          `Receipt peerId "${r.peerId}" does not match current binding "${seat.peerId || 'unbound'}" for seat "${seat.role}".`
        );
      }
      const outcome = String(r.outcome || '').trim().toLowerCase();
      if (operation === 'park') {
        if (seat.state === 'retiring' || seat.state === 'retired' || seat.state === 'closed') {
          throw new Error(`Cannot apply park receipt to seat "${seat.role}" because its state is "${seat.state}".`);
        }
        if (outcome === 'closed' || outcome === 'already_closed') {
          seat.state = 'parked';
          seat.windowDisposition = outcome;
          seat.parkedAt = now;
          delete seat.lastReceiptError;
        } else {
          seat.state = 'active';
          seat.windowDisposition = outcome === 'unknown' ? 'unknown' : 'stop_failed';
          if (r.error) seat.lastReceiptError = String(r.error);
        }
      } else if (operation === 'regroup') {
        if (seat.state === 'retiring' || seat.state === 'retired' || seat.state === 'closed') {
          throw new Error(`Cannot apply regroup receipt to seat "${seat.role}" because its state is "${seat.state}".`);
        }
        if (outcome === 'woken' || outcome === 'online') {
          seat.state = 'active';
          seat.windowDisposition = 'online';
          delete seat.lastReceiptError;
        } else {
          seat.state = 'parked';
          seat.windowDisposition = outcome === 'unknown' ? 'unknown' : 'wake_failed';
          if (r.error) seat.lastReceiptError = String(r.error);
        }
      } else if (operation === 'retire') {
        const cleanOpId = r.opId ? String(r.opId).trim() : null;
        if (seat.peerId && (!cleanPeerId || !cleanOpId)) {
          throw new Error(
            `Retire receipt for bound seat "${seat.role}" must pin its exact peer UUID and operation token ("${seat.role}@${seat.peerId}${seat.retireOpId ? `#${seat.retireOpId}` : '#<opId>'}=closed").`
          );
        }
        if (seat.state !== 'retiring') {
          if (seat.state === 'retired') {
            updated.push({ role: seat.role, state: seat.state, windowDisposition: seat.windowDisposition, skipped: true });
            continue;
          }
          throw new Error(
            `Seat "${seat.role}" is currently "${seat.state}", not retiring. Run "retire ${squadName} --role ${seat.role}" first (prevents stale retire receipts from closing a live replacement).`
          );
        }
        if (seat.retireOpId && cleanOpId !== seat.retireOpId) {
          throw new Error(
            `Retire receipt operation token "${cleanOpId || '(missing)'}" does not match current retirement operation "${seat.retireOpId}" for seat "${seat.role}".`
          );
        }
        if (outcome === 'closed' || outcome === 'already_closed') {
          seat.state = 'retired';
          seat.windowDisposition = outcome;
          seat.retiredAt = seat.retiredAt || now;
          delete seat.retireOpId;
          delete seat.lastReceiptError;
        } else {
          seat.state = 'retiring';
          seat.windowDisposition = outcome === 'unknown' ? 'unknown' : 'stop_failed';
          if (r.error) seat.lastReceiptError = String(r.error);
        }
      }
      updated.push({ role: seat.role, state: seat.state, windowDisposition: seat.windowDisposition });
    }

    const remaining = [];
    for (const seat of squad.seats) {
      if (!seat.peerId) continue;
      if (
        operation === 'park' &&
        seat.state !== 'retired' &&
        seat.state !== 'retiring' &&
        seat.state !== 'closed' &&
        (seat.windowDisposition === 'pending_stop' || seat.windowDisposition === 'stop_failed' || seat.windowDisposition === 'unknown')
      ) {
        remaining.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime, disposition: seat.windowDisposition, error: seat.lastReceiptError || null });
      } else if (
        operation === 'regroup' &&
        seat.state !== 'retired' &&
        seat.state !== 'retiring' &&
        seat.state !== 'closed' &&
        (seat.windowDisposition === 'pending_wake' || seat.windowDisposition === 'wake_failed' || seat.windowDisposition === 'unknown')
      ) {
        remaining.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime, disposition: seat.windowDisposition, error: seat.lastReceiptError || null });
      } else if (operation === 'retire' && seat.state === 'retiring') {
        remaining.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime, disposition: seat.windowDisposition || 'pending_stop', error: seat.lastReceiptError || null });
      }
    }

    squad.status = computeSquadStatus(squad.seats, squad);
    if (operation === 'park' && squad.status === 'parked') {
      squad.parkedAt = now;
    }
    if (operation === 'regroup' && squad.status === 'active' && remaining.length === 0) {
      squad.regroupedAt = now;
    }
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    return { squad, operation, updated, remaining, complete: remaining.length === 0 };
  });
}

/**
 * Mid-life Checkpoint (explicitly separate from Finish):
 * - Saves progress, exact checkout/commit evidence (with dirty flag), and deliberate loose ends.
 * - NEVER closes windows or shows a close-windows menu; always returns `nextAction: "continue"`.
 * - Produces a clean, bias-free `replacementBriefText` usable to brief a replacement specialist
 *   or an independent fresh reviewer without dragging in predecessor chat history.
 */
export function createCheckpoint({
  cwd = process.cwd(),
  squadName,
  summary = '',
  completed = [],
  inProgress = [],
  openQuestions = [],
  looseEnds = [],
  approvedLessons = [],
  author = 'Main',
  env = process.env,
}) {
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    assertSquadMutable(squad, 'checkpoint');

    const now = new Date().toISOString();
    const missionId = squad.missionId || squad.name;
    const checkoutEvidence = captureCheckoutEvidence(squad.workspace);
    const checkpointsDir = path.join(squadDir, 'checkpoints');
    fs.mkdirSync(checkpointsDir, { recursive: true });

    const nextSeq = (Array.isArray(squad.checkpoints) ? squad.checkpoints.length : 0) + 1;
    const checkpointId = `CP-${String(nextSeq).padStart(3, '0')}`;
    const filePath = path.join(checkpointsDir, `${checkpointId}.md`);

    const memorySource = {
      type: 'checkpoint',
      squadName: squad.name,
      missionId,
      checkpointId,
      checkoutEvidence,
      recordedAt: now,
    };

    const normalizedLooseEnds = looseEnds.map((item) =>
      typeof item === 'string' ? { text: item, area: squad.area || 'general' } : { area: squad.area || 'general', ...item }
    );
    const looseEndResult = recordLooseEnds({
      cwd: squad.workspace,
      items: normalizedLooseEnds,
      source: memorySource,
      env,
    });

    const normalizedLessons = approvedLessons.map((item) =>
      typeof item === 'string' ? { text: item, area: squad.area || 'general' } : { area: squad.area || 'general', ...item }
    );
    const lessonResult = recordLessons({
      cwd: squad.workspace,
      items: normalizedLessons,
      source: memorySource,
      env,
    });

    const syncedLooseEnds = [...looseEndResult.recorded, ...looseEndResult.updated];
    const checkpoint = {
      checkpointId,
      missionId,
      squadName: squad.name,
      workspace: squad.workspace,
      createdAt: now,
      author,
      filePath,
      checkoutEvidence,
      summary: String(summary || '').trim(),
      completed: completed.map((x) => String(x).trim()).filter(Boolean),
      inProgress: inProgress.map((x) => String(x).trim()).filter(Boolean),
      openQuestions: openQuestions.map((x) => String(x).trim()).filter(Boolean),
      looseEnds: syncedLooseEnds.map((l) => ({
        id: l.id,
        text: l.text,
        area: l.area,
        owner: l.owner,
        ...(l.clearingCondition ? { clearingCondition: l.clearingCondition } : {}),
      })),
      lessonIds: lessonResult.recorded.map((l) => l.id),
    };

    fs.writeFileSync(filePath, renderCheckpointMarkdown(checkpoint), 'utf8');

    squad.checkpoints = Array.isArray(squad.checkpoints) ? squad.checkpoints : [];
    squad.checkpoints.push({
      checkpointId,
      createdAt: now,
      summary: checkpoint.summary,
      filePath,
      commit: checkoutEvidence.commit,
      dirty: checkoutEvidence.dirty,
    });
    squad.latestCheckpoint = {
      checkpointId,
      createdAt: now,
      summary: checkpoint.summary,
      openQuestions: checkpoint.openQuestions,
      filePath,
      checkoutEvidence,
    };
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);

    fs.appendFileSync(
      squad.log,
      formatLogEntry({
        timestamp: now,
        who: author,
        text: `Checkpoint ${checkpointId} saved (${syncedLooseEnds.length} loose end(s) tracked, windows kept open).${checkpoint.summary ? ` ${checkpoint.summary}` : ''}`,
      }),
      'utf8'
    );

    const replacementBriefText = renderReplacementBrief({
      squadName: squad.name,
      checkpoint,
      charterPath: squad.charter,
      logPath: squad.log,
      artifactsDir: squad.artifactsDir,
    });

    return {
      squad,
      checkpoint,
      nextAction: 'continue',
      looseEndResult,
      lessonResult,
      replacementBriefText,
    };
  });
}

const RESOLVED_CLOSEOUT_DISPOSITIONS = new Set(['closed', 'already_closed', 'skipped_shared', 'accepted_open']);
const STOPPABLE_CLOSEOUT_DISPOSITIONS = new Set(['pending_stop', 'stop_failed', 'unknown']);

function isPendingCloseoutDisposition(d) {
  return !RESOLVED_CLOSEOUT_DISPOSITIONS.has(d?.disposition);
}

function syncCloseoutMemory(squad, env) {
  const closeout = squad.closeout;
  const memorySource = {
    type: 'finish',
    squadName: squad.name,
    missionId: closeout.missionId,
    closeoutId: closeout.closeoutId,
    checkoutEvidence: closeout.checkoutEvidence,
    recordedAt: closeout.sealedAt,
  };
  const looseEndResult = recordLooseEnds({
    cwd: squad.workspace,
    items: closeout.pendingLooseEnds || [],
    source: memorySource,
    env,
  });
  const lessonResult = recordLessons({
    cwd: squad.workspace,
    items: closeout.pendingLessons || [],
    source: memorySource,
    env,
  });
  const syncedLooseEnds = [...looseEndResult.recorded, ...looseEndResult.updated];
  const syncedLessons = [...lessonResult.recorded, ...lessonResult.skippedExisting];
  closeout.looseEnds = syncedLooseEnds.map((l) => ({
    id: l.id,
    text: l.text,
    area: l.area,
    owner: l.owner,
    ...(l.clearingCondition ? { clearingCondition: l.clearingCondition } : {}),
  }));
  closeout.looseEndIds = syncedLooseEnds.map((l) => l.id);
  closeout.approvedLessons = syncedLessons.map((l) => ({
    id: l.id,
    text: l.text,
    when: l.when,
    area: l.area,
  }));
  closeout.lessonIds = syncedLessons.map((l) => l.id);
  closeout.memorySynced = true;
  return { looseEndResult, lessonResult };
}

export function planFinish({
  cwd = process.cwd(),
  squadName,
  windowsInfo = null,
  callerId = null,
  confirmedRoles = [],
  env = process.env,
}) {
  const { squad, squadDir } = loadSquadFile(cwd, squadName);
  const reconciled = reconcileSquadStatus({ squad, windowsInfo, callerId });
  const confirmedSet = new Set(confirmedRoles.map((r) => String(r).trim()));

  if (squad.status === 'closeout_incomplete' && squad.closeout) {
    const remainingStops = (squad.closeout.seatDispositions || [])
      .filter(isPendingCloseoutDisposition)
      .map((d) => {
        const seat = reconciled.seats.find((s) => s.role === d.role);
        return {
          role: d.role,
          peerName: d.peerName,
          peerId: d.peerId,
          runtime: d.runtime,
          previousDisposition: d.disposition,
          liveState: seat?.liveState || 'unknown',
        };
      });
    return {
      retryMode: true,
      squad,
      existingCloseout: squad.closeout,
      memorySynced: Boolean(squad.closeout.memorySynced),
      remainingStops,
      warnings: [
        ...(!squad.closeout.memorySynced
          ? [`Closeout ${squad.closeout.closeoutId} has unsynced project memory entries — retry finish or finish-confirm to sync.`]
          : []),
        ...(remainingStops.length
          ? [`Closeout ${squad.closeout.closeoutId} is incomplete: ${remainingStops.length} window(s) still need verified closure.`]
          : []),
      ],
    };
  }

  const busySeats = [];
  const unconfirmedSeats = [];
  const foreignSeats = [];
  const missingSeats = [];
  const alreadyClosedSeats = [];
  const seatsToStop = [];
  const skippedSharedSeats = [];
  const warnings = [];

  for (const seat of reconciled.seats) {
    if (seat.state === 'retired' || seat.state === 'closed' || !seat.peerId) continue;

    const shared = findConflictingPeerClaim(seat.peerId, squadDir, seat.role, env);
    if (shared) {
      skippedSharedSeats.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId, runtime: seat.runtime, sharedWith: shared });
      warnings.push(`${seat.role} is shared with active/paused squad "${shared.squadName}" and will NOT be closed.`);
      continue;
    }

    if (seat.liveState === 'saved_offline') {
      alreadyClosedSeats.push({
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
        liveState: seat.liveState,
      });
      continue;
    }

    if (seat.liveState === 'missing') {
      missingSeats.push({
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
        liveState: seat.liveState,
      });
      warnings.push(
        `${seat.role} was not found in the live window list (unverified) — confirm "${seat.role}=already_closed" or "${seat.role}=accepted_open" after checking.`
      );
      continue;
    }

    if (seat.liveState === 'online_other' || seat.liveState === 'online_orphan') {
      foreignSeats.push({
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
        ownerName: seat.ownerName || 'another chat',
      });
      warnings.push(
        `${seat.role} is open under ${seat.ownerName || 'no active boss'} — Take over first to close it, or confirm "${seat.role}=accepted_open" to leave it open.`
      );
      continue;
    }

    if (seat.busy) {
      busySeats.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId });
      warnings.push(`${seat.role} is still working — closing now may discard live changes.`);
    } else if (seat.liveState === 'disconnected') {
      warnings.push(`${seat.role} is still running (disconnected from broker) — attempting stop.`);
    } else if ((seat.liveState === 'online_mine' || seat.liveState === 'online_open') && !confirmedSet.has(seat.role)) {
      unconfirmedSeats.push({ role: seat.role, peerName: seat.peerName, peerId: seat.peerId });
      warnings.push(
        seat.activityKnown === false
          ? `${seat.role} is open with no final handback confirmed (live busy status is not reported by windows list).`
          : `${seat.role} is open with no final handback confirmed (current work status unknown).`
      );
    } else if (seat.liveState === 'unknown') {
      warnings.push(`${seat.role}: live window state could not be checked (unknown).`);
    }

    seatsToStop.push({
      role: seat.role,
      peerName: seat.peerName,
      peerId: seat.peerId,
      runtime: seat.runtime,
      liveState: seat.liveState,
      busy: seat.busy,
    });
  }

  return {
    retryMode: false,
    squad,
    checkoutEvidence: captureCheckoutEvidence(squad.workspace),
    workSummary: reconciled.workSummary,
    windowSummary: reconciled.windowSummary,
    busySeats,
    unconfirmedSeats,
    foreignSeats,
    missingSeats,
    alreadyClosedSeats,
    skippedSharedSeats,
    seatsToStop,
    warnings,
    choices: ['Finish', ...(busySeats.length || unconfirmedSeats.length ? ['Wait for handback'] : []), 'Pause instead', 'Cancel'],
  };
}

export function beginFinish({
  cwd = process.cwd(),
  squadName,
  workOutcome = 'unverified',
  summary = '',
  changes = [],
  looseEnds = [],
  approvedLessons = [],
  acceptedUncertainty = '',
  windowsInfo = null,
  callerId = null,
  env = process.env,
}) {
  const validOutcomes = new Set(['met', 'partial', 'unverified']);
  if (!validOutcomes.has(workOutcome)) {
    throw new Error(`Invalid work outcome "${workOutcome}". Expected "met", "partial", or "unverified".`);
  }

  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    if (squad.status === 'finished' || squad.closeout?.closureState === 'complete') {
      let looseEndResult = { recorded: [], updated: [], skippedClosed: [] };
      let lessonResult = { recorded: [], skippedExisting: [] };
      if (squad.closeout && !squad.closeout.memorySynced) {
        const synced = syncCloseoutMemory(squad, env);
        looseEndResult = synced.looseEndResult;
        lessonResult = synced.lessonResult;
        fs.mkdirSync(squad.artifactsDir, { recursive: true });
        fs.writeFileSync(squad.closeout.filePath, renderCloseoutMarkdown(squad.closeout), 'utf8');
        squad.updatedAt = new Date().toISOString();
        writeJsonAtomic(manifestPath, squad);
      }
      return {
        squad,
        closeout: squad.closeout,
        alreadyFinished: true,
        seatsToStop: [],
        unresolvedDispositions: [],
        looseEndResult,
        lessonResult,
      };
    }

    const now = new Date().toISOString();

    if (squad.status === 'closeout_incomplete' && squad.closeout) {
      let looseEndResult = { recorded: [], updated: [], skippedClosed: [] };
      let lessonResult = { recorded: [], skippedExisting: [] };
      let dirty = false;

      if (!squad.closeout.memorySynced) {
        const synced = syncCloseoutMemory(squad, env);
        looseEndResult = synced.looseEndResult;
        lessonResult = synced.lessonResult;
        dirty = true;
      }

      const reconciled = windowsInfo ? reconcileSquadStatus({ squad, windowsInfo, callerId }) : null;
      const liveByRole = new Map((reconciled?.seats || []).map((s) => [s.role, s]));
      const remainingStops = [];
      const unresolvedDispositions = [];

      for (const d of squad.closeout.seatDispositions || []) {
        if (!isPendingCloseoutDisposition(d)) continue;
        const rawSeat = squad.seats.find((s) => s.role === d.role);
        if (!rawSeat || rawSeat.state === 'retired' || rawSeat.peerId !== d.peerId) {
          d.disposition = 'skipped_shared';
          d.note = 'Seat retired or rebound before closeout retry — skipped';
          dirty = true;
          continue;
        }
        const shared = findConflictingPeerClaim(d.peerId, squadDir, d.role, env);
        if (shared) {
          d.disposition = 'skipped_shared';
          d.note = `Now claimed by squad "${shared.squadName}" — skipped on retry`;
          dirty = true;
          continue;
        }

        const live = liveByRole.get(d.role);
        if (live?.liveState === 'saved_offline') {
          d.disposition = 'already_closed';
          d.verifiedAt = now;
          delete d.error;
          rawSeat.state = 'closed';
          rawSeat.windowDisposition = 'already_closed';
          rawSeat.closedAt = now;
          dirty = true;
          continue;
        }
        if (live && (live.liveState === 'online_other' || live.liveState === 'online_orphan')) {
          const nextNote = `Open under ${live.ownerName || 'no active boss'} — Take over first or confirm "${d.role}=accepted_open"`;
          if (d.disposition !== 'needs_takeover' || d.note !== nextNote) {
            d.disposition = 'needs_takeover';
            d.note = nextNote;
            dirty = true;
          }
        } else if (live && live.liveState === 'missing') {
          const nextNote = 'Not found in live broker list (unverified) — confirm already_closed or accepted_open';
          if (d.disposition !== 'missing_unverified' || d.note !== nextNote) {
            d.disposition = 'missing_unverified';
            d.note = nextNote;
            dirty = true;
          }
        } else if (
          (d.disposition === 'needs_takeover' || d.disposition === 'missing_unverified') &&
          live &&
          (live.liveState === 'online_mine' || live.liveState === 'online_open' || live.liveState === 'disconnected')
        ) {
          d.disposition = 'pending_stop';
          delete d.note;
          dirty = true;
        }

        unresolvedDispositions.push({
          role: d.role,
          peerName: d.peerName,
          peerId: d.peerId,
          runtime: d.runtime,
          disposition: d.disposition,
          note: d.note || null,
        });
        if (STOPPABLE_CLOSEOUT_DISPOSITIONS.has(d.disposition)) {
          remainingStops.push({ role: d.role, peerName: d.peerName, peerId: d.peerId, runtime: d.runtime });
        }
      }

      if (unresolvedDispositions.length === 0) {
        squad.closeout.closureState = 'complete';
        squad.finishedAt = now;
        dirty = true;
      }

      if (dirty) {
        squad.status = computeSquadStatus(squad.seats, squad);
        squad.updatedAt = now;
        fs.mkdirSync(squad.artifactsDir, { recursive: true });
        fs.writeFileSync(squad.closeout.filePath, renderCloseoutMarkdown(squad.closeout), 'utf8');
        writeJsonAtomic(manifestPath, squad);
        updateCharterFile(squad);
      }

      return {
        squad,
        closeout: squad.closeout,
        resumedRetry: true,
        alreadyFinished: false,
        seatsToStop: remainingStops,
        unresolvedDispositions,
        looseEndResult,
        lessonResult,
      };
    }

    const missionId = squad.missionId || squad.name;
    const closeoutId = `CO-${missionId.slice(0, 8).toUpperCase()}`;
    const checkoutEvidence = captureCheckoutEvidence(squad.workspace);
    const reconciled = reconcileSquadStatus({ squad, windowsInfo, callerId });

    const seatsToStop = [];
    const unresolvedDispositions = [];
    const seatDispositions = [];

    for (const seat of reconciled.seats) {
      if (seat.state === 'retired' || seat.state === 'closed' || !seat.peerId) continue;

      const shared = findConflictingPeerClaim(seat.peerId, squadDir, seat.role, env);
      if (shared) {
        seatDispositions.push({
          role: seat.role,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          disposition: 'skipped_shared',
          note: `Shared with squad "${shared.squadName}"`,
        });
        continue;
      }

      if (seat.liveState === 'saved_offline') {
        seatDispositions.push({
          role: seat.role,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          disposition: 'already_closed',
        });
        const rawSeat = squad.seats.find((s) => s.role === seat.role);
        if (rawSeat) {
          rawSeat.state = 'closed';
          rawSeat.windowDisposition = 'already_closed';
          rawSeat.closedAt = now;
        }
        continue;
      }

      if (seat.liveState === 'missing') {
        const entry = {
          role: seat.role,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          disposition: 'missing_unverified',
          note: 'Not found in live broker list (unverified) — confirm already_closed or accepted_open',
        };
        seatDispositions.push(entry);
        unresolvedDispositions.push(entry);
        continue;
      }

      if (seat.liveState === 'online_other' || seat.liveState === 'online_orphan') {
        const entry = {
          role: seat.role,
          peerName: seat.peerName,
          peerId: seat.peerId,
          runtime: seat.runtime,
          disposition: 'needs_takeover',
          note: `Open under ${seat.ownerName || 'no active boss'} — Take over and retry, or confirm accepted_open`,
        };
        seatDispositions.push(entry);
        unresolvedDispositions.push(entry);
        continue;
      }

      seatsToStop.push({
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
      });
      const entry = {
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
        disposition: 'pending_stop',
      };
      seatDispositions.push(entry);
      unresolvedDispositions.push(entry);
    }

    const normalizedLooseEnds = looseEnds.map((item) =>
      typeof item === 'string' ? { text: item, area: squad.area || 'general' } : { area: squad.area || 'general', ...item }
    );
    const normalizedLessons = approvedLessons.map((item) =>
      typeof item === 'string' ? { text: item, area: squad.area || 'general' } : { area: squad.area || 'general', ...item }
    );

    const closureState = unresolvedDispositions.length === 0 ? 'complete' : 'incomplete';
    const closeoutPath = path.join(squad.artifactsDir, 'CLOSEOUT.md');

    // Step 1 (crash-safe journal): persist the sealed closeout payload to squad.json FIRST
    const closeout = {
      closeoutId,
      missionId,
      squadName: squad.name,
      workspace: squad.workspace,
      sealedAt: now,
      filePath: closeoutPath,
      workOutcome,
      closureState: 'incomplete',
      checkoutEvidence,
      summary: String(summary || '').trim(),
      changes: changes.map((c) => String(c).trim()).filter(Boolean),
      acceptedUncertainty: String(acceptedUncertainty || '').trim(),
      pendingLooseEnds: normalizedLooseEnds,
      pendingLessons: normalizedLessons,
      looseEnds: [],
      looseEndIds: [],
      approvedLessons: [],
      lessonIds: [],
      seatDispositions,
      memorySynced: false,
    };

    squad.closeout = closeout;
    squad.status = computeSquadStatus(squad.seats, squad);
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);

    // Step 2: idempotently sync project memory, record durable IDs, write CLOSEOUT.md, and finalize closureState
    const { looseEndResult, lessonResult } = syncCloseoutMemory(squad, env);
    closeout.closureState = closureState;
    fs.mkdirSync(squad.artifactsDir, { recursive: true });
    fs.writeFileSync(closeoutPath, renderCloseoutMarkdown(closeout), 'utf8');

    squad.status = computeSquadStatus(squad.seats, squad);
    if (closureState === 'complete') {
      squad.finishedAt = now;
    }
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    fs.appendFileSync(
      squad.log,
      formatLogEntry({
        timestamp: now,
        who: 'Main',
        text: `Sealed closeout ${closeoutId} (work=${workOutcome}, closure=${closureState}, ${seatsToStop.length} window(s) to stop, ${closeout.looseEnds.length} loose end(s) carried).`,
      }),
      'utf8'
    );

    return {
      squad,
      closeout,
      resumedRetry: false,
      alreadyFinished: false,
      seatsToStop,
      unresolvedDispositions,
      looseEndResult,
      lessonResult,
    };
  });
}

export function recordFinishReceipts({ cwd = process.cwd(), squadName, receipts = [], env = process.env }) {
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    if (!squad.closeout) {
      throw new Error(`Squad "${squadName}" has no active closeout. Run "finish" first.`);
    }
    const now = new Date().toISOString();
    let recoveredMemory = false;
    if (!squad.closeout.memorySynced) {
      syncCloseoutMemory(squad, env);
      recoveredMemory = true;
    }
    if (squad.status === 'finished' || squad.closeout.closureState === 'complete') {
      if (recoveredMemory) {
        fs.mkdirSync(squad.artifactsDir, { recursive: true });
        fs.writeFileSync(squad.closeout.filePath, renderCloseoutMarkdown(squad.closeout), 'utf8');
        squad.updatedAt = now;
        writeJsonAtomic(manifestPath, squad);
      }
      return {
        squad,
        closeout: squad.closeout,
        complete: true,
        alreadyFinished: true,
        remainingStops: [],
      };
    }

    for (const r of receipts) {
      const disp = (squad.closeout.seatDispositions || []).find(
        (d) => (r.role && d.role === r.role) || (r.peerId && d.peerId === String(r.peerId).toLowerCase())
      );
      if (!disp || !isPendingCloseoutDisposition(disp)) continue;
      const outcome = String(r.outcome || '').trim().toLowerCase();
      if (outcome === 'closed' || outcome === 'already_closed') {
        disp.disposition = outcome;
        delete disp.error;
        disp.verifiedAt = now;
        const rawSeat = squad.seats.find((s) => s.role === disp.role);
        if (rawSeat && rawSeat.peerId === disp.peerId) {
          rawSeat.state = 'closed';
          rawSeat.windowDisposition = outcome;
          rawSeat.closedAt = now;
        }
      } else if (outcome === 'accepted_open') {
        disp.disposition = 'accepted_open';
        delete disp.error;
        disp.verifiedAt = now;
        disp.note = r.error ? String(r.error) : 'Captain explicitly accepted leaving window open';
      } else {
        disp.disposition = outcome === 'unknown' ? 'unknown' : 'stop_failed';
        if (r.error) disp.error = String(r.error);
        disp.verifiedAt = now;
      }
    }

    const remainingStops = (squad.closeout.seatDispositions || [])
      .filter(isPendingCloseoutDisposition)
      .map((d) => ({
        role: d.role,
        peerName: d.peerName,
        peerId: d.peerId,
        runtime: d.runtime,
        disposition: d.disposition,
        error: d.error || null,
        note: d.note || null,
      }));

    squad.closeout.closureState = remainingStops.length === 0 ? 'complete' : 'incomplete';
    squad.status = computeSquadStatus(squad.seats, squad);
    if (squad.closeout.closureState === 'complete') {
      squad.finishedAt = now;
    }
    squad.updatedAt = now;

    fs.mkdirSync(squad.artifactsDir, { recursive: true });
    fs.writeFileSync(squad.closeout.filePath, renderCloseoutMarkdown(squad.closeout), 'utf8');
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    fs.appendFileSync(
      squad.log,
      formatLogEntry({
        timestamp: now,
        who: 'Main',
        text:
          remainingStops.length === 0
            ? `Finished squad "${squad.name}" — all planned windows resolved.`
            : `Closeout incomplete for squad "${squad.name}" — ${remainingStops.length} window(s) still require resolution.`,
      }),
      'utf8'
    );

    return {
      squad,
      closeout: squad.closeout,
      complete: remainingStops.length === 0,
      alreadyFinished: false,
      remainingStops,
    };
  });
}

export function addSeat({ cwd = process.cwd(), squadName, expertId, role, runtime, model, env = process.env }) {
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    assertSquadMutable(squad, 'add a seat');
    const parsed = parseSeatInput(expertId);
    if (role && parsed.role && role !== parsed.role) {
      throw new Error(
        `Conflicting role specification: positional "${expertId}" and --role "${role}". Specify one.`
      );
    }
    const effectiveExpertId = parsed.expert;
    const effectiveRole = role ?? parsed.role;
    const expert = resolveExpert(squad.workspace, effectiveExpertId, { allowRetired: false, env });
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

    const { runtime: resolvedRuntime, model: resolvedModel, compatibilityNote } = resolveSeatRuntimeAndModel({
      role: resolvedRole,
      expert,
      perSeatRuntime: runtime,
      perSeatModel: model,
    });
    const housePlaybook = loadHousePlaybook(env);
    const { copiedGuides, unresolvedGuides } = snapshotSeatGuides(expert, resolvedRole, squad.workspace, squadDir, {
      dryRun: false,
      env,
    });
    const peerName = `${squadName}.${resolvedRole}`;
    const notesPath = path.join(squadDir, 'members', `${resolvedRole}.md`);
    const frozenBriefPath = path.join(squadDir, 'members', `${resolvedRole}.brief.md`);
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
      briefPath: notesPath,
      notesPath,
      frozenBriefPath,
      kickoffMessageId: null,
      state: 'pending',
      addedAt: now,
    };

    fs.writeFileSync(
      frozenBriefPath,
      renderFrozenSeatBrief({
        squadName,
        missionId: squad.missionId || squad.name,
        workspace: squad.workspace,
        seat,
        expert,
        charterPath: squad.charter,
        logPath: squad.log,
        artifactsDir: squad.artifactsDir,
        goal: squad.goal || '',
        doneWhen: squad.doneWhen || '',
        outOfBounds: squad.outOfBounds || '',
        housePlaybook,
        copiedGuides,
        unresolvedGuides,
        frozenAt: now,
      }),
      'utf8'
    );
    fs.writeFileSync(
      notesPath,
      renderMemberNotebook({
        squadName,
        workspace: squad.workspace,
        seat,
        expert,
        frozenBriefPath,
        charterPath: squad.charter,
        logPath: squad.log,
        artifactsDir: squad.artifactsDir,
      }),
      'utf8'
    );

    squad.seats.push(seat);
    squad.status = computeSquadStatus(squad.seats, squad);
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

    const kickoffText = squad.latestCheckpoint
      ? renderReplacementBrief({
          squadName,
          role: seat.role,
          expertId: seat.expert,
          seat,
          checkpoint: squad.latestCheckpoint,
          charterPath: squad.charter,
          logPath: squad.log,
          artifactsDir: squad.artifactsDir,
        })
      : renderKickoffMessage({
          squadName,
          seat,
          charterPath: squad.charter,
          logPath: squad.log,
          artifactsDir: squad.artifactsDir,
        });

    const spawnSpec = {
      role: seat.role,
      expert: seat.expert,
      runtime: seat.runtime,
      peerName: seat.peerName,
      cwd: seat.cwd,
      ...(seat.model ? { model: seat.model } : {}),
      briefPath: seat.briefPath,
      notesPath: seat.notesPath,
      frozenBriefPath: seat.frozenBriefPath,
      kickoffText,
    };

    return {
      squad,
      seat,
      spawnSpec,
      copiedGuides,
      ...(unresolvedGuides.length ? { unresolvedGuides } : {}),
      ...(compatibilityNote ? { modelCompatibilityNote: compatibilityNote } : {}),
    };
  });
}

export function retireSeat({
  cwd = process.cwd(),
  squadName,
  role,
  reason = '',
  closed = false,
  windowsInfo = null,
  callerId = null,
  env = process.env,
}) {
  validateSlug(role, 'role');
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad, manifestPath } = loadSquadFile(cwd, squadName);
    assertSquadMutable(squad, 'retire a seat');
    const seat = squad.seats.find((s) => s.role === role);
    if (!seat) {
      throw new Error(`Role "${role}" not found in squad "${squadName}".`);
    }

    const reusedByLiveSeat = seat.peerId ? Boolean(findConflictingPeerClaim(seat.peerId, squadDir, role, env)) : false;
    const reconciled = windowsInfo ? reconcileSquadStatus({ squad, windowsInfo, callerId }) : null;
    const live = reconciled?.seats.find((s) => s.role === role) || null;
    const alreadyClosedLive = live?.liveState === 'saved_offline';
    const needsStop = Boolean(seat.peerId && !reusedByLiveSeat && !closed && !alreadyClosedLive);

    if (seat.state === 'retired') {
      return { squad, seat, stopTarget: null, alreadyRetired: true };
    }
    if (seat.state === 'retiring' && needsStop) {
      const stopTarget = {
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
        retireOpId: seat.retireOpId || null,
      };
      return { squad, seat, stopTarget, alreadyRetired: true, pendingStop: true };
    }

    const now = new Date().toISOString();
    let stopTarget = null;
    if (needsStop) {
      const retireOpId = crypto.randomUUID().slice(0, 8);
      seat.state = 'retiring';
      seat.windowDisposition = 'pending_stop';
      seat.retireOpId = retireOpId;
      seat.retiringAt = now;
      stopTarget = {
        role: seat.role,
        peerName: seat.peerName,
        peerId: seat.peerId,
        runtime: seat.runtime,
        retireOpId,
      };
    } else {
      seat.state = 'retired';
      seat.windowDisposition = alreadyClosedLive ? 'already_closed' : closed ? 'closed' : 'retired';
      seat.retiredAt = now;
      delete seat.retireOpId;
    }
    if (reason) seat.retiredReason = reason;

    squad.status = computeSquadStatus(squad.seats, squad);
    squad.updatedAt = now;
    writeJsonAtomic(manifestPath, squad);
    updateCharterFile(squad);

    fs.appendFileSync(
      squad.log,
      formatLogEntry({
        timestamp: now,
        who: 'Main',
        text: needsStop
          ? `Retiring seat "${role}" (${seat.peerName}) — awaiting stop receipt.${reason ? ` Reason: ${reason}` : ''}`
          : `Retired seat "${role}" (${seat.peerName}).${reason ? ` Reason: ${reason}` : ''}`,
      }),
      'utf8'
    );

    return {
      squad,
      seat,
      alreadyRetired: false,
      pendingStop: needsStop,
      stopTarget,
    };
  });
}

export function appendSquadLog({ cwd = process.cwd(), squadName, who = 'Main', text, env = process.env }) {
  if (!text || !String(text).trim()) {
    throw new Error('Missing required --text for log entry.');
  }
  const squadDir = getSquadDir(cwd, squadName, env);
  return withSquadLock(squadDir, () => {
    const { squad } = loadSquadFile(cwd, squadName);
    assertSquadMutable(squad, 'append to log');
    const entry = formatLogEntry({ who, text });
    fs.appendFileSync(squad.log, entry, 'utf8');
    return { logPath: squad.log, entry: entry.trim() };
  });
}
