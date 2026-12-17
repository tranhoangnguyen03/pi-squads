import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { auditExpertsAndOverrides, listExperts } from './experts.mjs';
import { auditFormations, listFormations } from './formations.mjs';
import { queryProjectMemory } from './memory.mjs';
import { canonicalizeWorkspace, getSquadsHome, resolveProjectIdentity } from './paths.mjs';
import { loadHousePlaybook } from './playbook.mjs';
import { listSquads, readGoalFromCharter, reconcileSquadStatus } from './squad-store.mjs';

const execFileAsync = promisify(execFile);

const CARD_WIDTH = 70;
const INNER_WIDTH = CARD_WIDTH - 4;

export const MIN_PI_COMMS_VERSION = '0.6.1';

export const STARTER_PROMPT =
  'Walk me through opening one teammate, asking them to say hello and report their folder, then closing them cleanly.';

export const GUIDE_DATA = {
  starterPrompt: STARTER_PROMPT,
  platformNotes: [
    'Pi: Interactive floating Captain\'s View (/squads with tabs 1–4, arrow keys, c to clean up) + plain-English chat. Connects automatically.',
    'Antigravity: /squads prints a read-only snapshot card in chat—then just tell Main what to do in plain English. Manual chats connect once via /pi-comms:comms-connect; teammate replies arrive when Main finishes its turn.',
  ],
  terms: [
    {
      term: 'Main',
      meaning: 'The chat you are talking to right now (your HQ in Pi or Antigravity).',
    },
    {
      term: 'Window',
      meaning: 'A live teammate in its own visible terminal. Click in anytime to steer it directly.',
    },
    {
      term: 'Expert',
      meaning: 'A reusable specialist profile (Backend, Designer, DevOps, Reviewer, or your own).',
    },
    {
      term: 'Squad',
      meaning: 'A named team for one project with private shared memory (never clutters Git).',
    },
    {
      term: 'Shared Goal',
      meaning: 'One team summary page that only Main updates, so teammates never overwrite each other.',
    },
    {
      term: 'Park',
      meaning: 'Save the team\'s decisions and close all its windows cleanly at end of day.',
    },
    {
      term: 'Regroup',
      meaning: 'Reopen those exact saved windows days later with their memory and approvals intact.',
    },
    {
      term: 'Checkpoint',
      meaning: 'Save a mid-mission milestone snapshot (what is done, branch/commit, open loose ends) while keeping windows open.',
    },
    {
      term: 'Finish',
      meaning: 'Close a completed mission cleanly: check busy/shared windows first, seal the closeout summary, save loose ends & approved lessons to project memory, then archive read-only.',
    },
    {
      term: 'Loose End',
      meaning: 'A deliberate follow-up item saved in your project memory (never silently resurrected once marked done or dropped).',
    },
    {
      term: 'House Playbook',
      meaning: 'Optional global MUST rules (always on top of every brief) and House Defaults shared across all your teams.',
    },
    {
      term: 'Project Override',
      meaning: 'Partial specialist tweak for one project (add or replace one section only) — shared across linked Git worktrees.',
    },
    {
      term: 'Project Memory',
      meaning: 'Private per-project notebook of open loose ends and approved lessons—shared across linked Git worktrees of the same repo, never mixed across different projects.',
    },
    {
      term: 'Approval',
      meaning: 'Permission to talk. Owning a teammate (by opening or taking it over) approves chat automatically unless you explicitly revoked it.',
    },
    {
      term: 'Ownership',
      meaning: 'Each teammate belongs to the Main chat that opened it. One Main can never accidentally close or wake another squad\'s windows.',
    },
    {
      term: 'Take over',
      meaning: 'Move a leftover teammate (or one from another chat) into your current chat — asks your approval once, and chat approval comes with it.',
    },
    {
      term: 'Clean up',
      meaning: 'Sweep leftover windows with no active boss and dead crash records. Never touches active squads or saved chat history.',
    },
  ],
  quickStart: [
    `30-second test: "${STARTER_PROMPT}"`,
    'Start a team: "Assemble a squad called demo with a Product Designer and Backend Engineer."',
    'Work & checkpoint: "Save a checkpoint for demo" (keeps windows open and ready for swaps).',
    'Pause or finish: "Park demo" for tomorrow, or "Finish demo" when the mission is done.',
  ],
  cheatSheet: [
    { goal: 'Open this Captain\'s View', say: '"Show my squads, experts, and guide"', shortcut: '/squads (Pi modal · Antigravity snapshot)' },
    { goal: 'Check setup & versions', say: '"Check if my squad setup is ready"', shortcut: 'pi-squads doctor' },
    { goal: 'Start a named team', say: '"Assemble squad checkout with Designer + Backend"', shortcut: 'pi-squads prepare ...' },
    { goal: 'Open one quick helper', say: '"Open a Pi reviewer in this folder"', shortcut: 'pi-comms windows spawn' },
    { goal: 'Send parallel work', say: '"Have Designer sketch X and Backend audit Y"', shortcut: '(Main stays free to chat)' },
    { goal: 'Steer one teammate', say: 'Click their terminal window and type directly', shortcut: '(They update Main)' },
    { goal: 'Save mid-mission progress', say: '"Checkpoint checkout — API done, UI left"', shortcut: 'pi-squads checkpoint checkout ...' },
    { goal: 'Finish a completed mission', say: '"Finish checkout and bank the retry lesson"', shortcut: 'pi-squads finish checkout --preview' },
    { goal: 'Review project loose ends & lessons', say: '"Show open loose ends for this project"', shortcut: 'pi-squads memory show' },
    { goal: 'Take over a leftover or other chat\'s teammate', say: '"Take over yesterday\'s checkout squad" or "Take over helper from Chat A"', shortcut: 'Ask Main (or Pi /squads → Windows)' },
    { goal: 'Clean up leftover windows', say: '"Clean up leftover windows"', shortcut: 'Ask Main · Pi /squads → c · pi-comms cleanup' },
    { goal: 'Wrap up for the day', say: '"Park checkout"', shortcut: 'pi-squads park checkout' },
    { goal: 'Pick up days later', say: '"Regroup checkout — focus on promo codes"', shortcut: 'pi-squads regroup checkout' },
    { goal: 'Swap or retire a role', say: '"Retire Designer from checkout and add DevOps"', shortcut: 'pi-squads add / retire' },
  ],
};

function runtimeLabel(rt) {
  if (rt === 'pi') return 'Pi';
  if (rt === 'agy') return 'Antigravity';
  return rt || 'Peer';
}

function truncate(text, maxLen) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  if (maxLen <= 1) return s.slice(0, maxLen);
  return `${s.slice(0, maxLen - 1)}…`;
}

function wrapLines(text, maxLen) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return [''];
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word.length > maxLen ? truncate(word, maxLen) : word;
    } else if (current.length + 1 + word.length <= maxLen) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word.length > maxLen ? truncate(word, maxLen) : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function boxLine(text = '') {
  const singleLine = String(text ?? '').replace(/[\r\n\t]+/g, ' ');
  const clean =
    singleLine.length <= INNER_WIDTH ? singleLine : `${singleLine.slice(0, INNER_WIDTH - 1)}…`;
  return `│ ${clean.padEnd(INNER_WIDTH)} │`;
}

function boxTop() {
  return `┌${'─'.repeat(CARD_WIDTH - 2)}┐`;
}

function boxSep() {
  return `├${'─'.repeat(CARD_WIDTH - 2)}┤`;
}

function boxBottom() {
  return `└${'─'.repeat(CARD_WIDTH - 2)}┘`;
}

function tabHeader(activeTab) {
  const tabs = [
    ['squads', '1 Squads'],
    ['experts', '2 Experts'],
    ['windows', '3 Windows'],
    ['guide', '4 Guide'],
  ];
  const bar = tabs.map(([key, label]) => (key === activeTab ? `[${label}]` : ` ${label} `)).join(' ');
  return `CAPTAIN'S VIEW  ${bar}`;
}

export function resolvePiCommsBin(env = process.env) {
  const explicit = env.PI_COMMS_BIN?.trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  const binNames = process.platform === 'win32'
    ? ['pi-comms.cmd', 'pi-comms-agy.cmd']
    : ['pi-comms', 'pi-comms-agy'];
  const envPath = env.PATH || '';
  for (const binName of binNames) {
    for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
      const candidate = path.join(dir, binName);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || path.join(home, '.pi', 'agent');
  const fallbacks = [
    ...binNames.map((b) => path.join(home, '.local', 'bin', b)),
    ...binNames.map((b) => path.join(agentDir, 'npm', 'node_modules', '.bin', b)),
    path.join(agentDir, 'npm', 'node_modules', 'pi-comms', 'dist', 'antigravity', 'pi-comms.js'),
    path.join(agentDir, 'npm', 'node_modules', 'pi-comms', 'dist', 'antigravity', 'cli.js'),
  ];
  for (const candidate of fallbacks) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function buildCommsSpawnSpec(binPath, args, env = process.env) {
  const isJs = /\.(?:mjs|js|cjs)$/i.test(binPath);
  if (isJs) {
    return { cmd: process.execPath, argv: [binPath, ...args], opts: { env, encoding: 'utf8', windowsHide: true } };
  }
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(binPath)) {
    const comspec = env.ComSpec?.trim() || 'cmd.exe';
    const quoted = [binPath, ...args].map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ');
    return {
      cmd: comspec,
      argv: ['/d', '/s', '/c', `"${quoted}"`],
      opts: { env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true },
    };
  }
  return { cmd: binPath, argv: args, opts: { env, encoding: 'utf8', windowsHide: true } };
}

function parseSemver(raw) {
  const m = String(raw || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isVersionAtLeast(version, minVersion = MIN_PI_COMMS_VERSION) {
  const a = parseSemver(version);
  const b = parseSemver(minVersion);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

export function detectPiCommsVersion(binPath) {
  if (!binPath) return null;
  let target = binPath;
  try {
    target = fs.realpathSync(binPath);
  } catch {
    // Keep original path
  }
  let dir = path.dirname(target);
  for (let depth = 0; depth < 5; depth += 1) {
    const versionFile = path.join(dir, 'VERSION');
    if (fs.existsSync(versionFile)) {
      const v = fs.readFileSync(versionFile, 'utf8').trim();
      if (parseSemver(v)) return v;
    }
    const pkgFile = path.join(dir, 'package.json');
    if (fs.existsSync(pkgFile)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
        if (pkg?.name === 'pi-comms' && parseSemver(pkg.version)) {
          return String(pkg.version).trim();
        }
      } catch {
        // Continue walking up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function formatCommsCompatError(binPath, rawError) {
  const text = String(rawError || '').trim();
  const detected = detectPiCommsVersion(binPath);
  const looksPreWindowsCli =
    /unexpected argument ["']?windows["']?/i.test(text) ||
    /prompts are read only from -p\/--print/i.test(text) ||
    /unknown (?:sub)?command.*windows/i.test(text);
  if (looksPreWindowsCli || (detected && !isVersionAtLeast(detected, MIN_PI_COMMS_VERSION))) {
    const verText = detected ? `v${detected}` : 'an older pre-0.6.1 version';
    return (
      `Outdated pi-comms detected (${verText} at ${binPath}; v${MIN_PI_COMMS_VERSION}+ required). ` +
      `Update Pi: "pi install npm:pi-comms" · Update Antigravity: "pi-comms install" — then restart your chat and retry.`
    );
  }
  return text || 'Unable to read live windows from pi-comms.';
}

export function runDoctorCheck({ cwd = process.cwd(), env = process.env } = {}) {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const bin = resolvePiCommsBin(env);
  const version = bin ? detectPiCommsVersion(bin) : null;
  const agyCommsPlugin = path.join(home, '.gemini', 'config', 'plugins', 'pi-comms', 'plugin.json');
  const agySquadsPlugin = path.join(home, '.gemini', 'config', 'plugins', 'pi-squads', 'plugin.json');
  let agyCommsVersion = null;
  if (fs.existsSync(agyCommsPlugin)) {
    try {
      agyCommsVersion = JSON.parse(fs.readFileSync(agyCommsPlugin, 'utf8'))?.version || null;
    } catch {
      agyCommsVersion = null;
    }
  }
  const winInfo = queryCommsWindows(env);
  const cliOk = Boolean(bin && !winInfo.error && (!version || isVersionAtLeast(version, MIN_PI_COMMS_VERSION)));
  const agyCommsInstalled = fs.existsSync(agyCommsPlugin);
  const agyCommsOk = !agyCommsInstalled || (agyCommsVersion ? isVersionAtLeast(agyCommsVersion, MIN_PI_COMMS_VERSION) : false);
  const agySquadsInstalled = fs.existsSync(agySquadsPlugin);

  const issues = [];
  if (!bin) {
    issues.push(`pi-comms CLI not found. Install v${MIN_PI_COMMS_VERSION}+ via "pi install npm:pi-comms" (Pi) or "pi-comms install" (Antigravity).`);
  } else if (winInfo.error) {
    issues.push(winInfo.error);
  } else if (version && !isVersionAtLeast(version, MIN_PI_COMMS_VERSION)) {
    issues.push(formatCommsCompatError(bin, ''));
  }
  if (agyCommsInstalled && !agyCommsOk) {
    issues.push(
      `Antigravity pi-comms plugin is outdated (${agyCommsVersion ? `v${agyCommsVersion}` : 'pre-0.6.1'}; v${MIN_PI_COMMS_VERSION}+ required). Run "pi-comms install" and restart Antigravity.`
    );
  }

  const expertAudit = auditExpertsAndOverrides(cwd, env);
  const formationAudit = auditFormations(cwd, env);
  const playbook = loadHousePlaybook(env);
  const catalogIssues = [...expertAudit.issues, ...formationAudit.issues];
  const catalogWarnings = [...playbook.warnings, ...expertAudit.warnings, ...formationAudit.warnings];
  issues.push(...catalogIssues);

  return {
    ready: issues.length === 0,
    minPiCommsVersion: MIN_PI_COMMS_VERSION,
    workspace: canonicalizeWorkspace(cwd),
    squadsHome: getSquadsHome(env),
    piComms: {
      found: Boolean(bin),
      path: bin,
      version,
      compatible: cliOk,
      brokerOnline: Boolean(winInfo.brokerOnline),
      windowCount: winInfo.peers.length,
      leftoverSummary: winInfo.leftoverSummary,
      error: winInfo.error,
    },
    antigravity: {
      commsPluginInstalled: agyCommsInstalled,
      commsPluginVersion: agyCommsVersion,
      commsPluginCompatible: agyCommsOk,
      squadsPluginInstalled: agySquadsInstalled,
    },
    catalogHealth: {
      ok: catalogIssues.length === 0,
      playbookExists: playbook.exists,
      mustRuleCount: playbook.mustRules.length,
      defaultRuleCount: playbook.houseDefaults.length,
      issues: catalogIssues,
      warnings: catalogWarnings,
    },
    issues,
    warnings: catalogWarnings,
    starterPrompt: STARTER_PROMPT,
  };
}

function parseCommsCliError(err, binPath) {
  const stdout = typeof err?.stdout === 'string' ? err.stdout.trim() : '';
  if (stdout) {
    try {
      const parsed = JSON.parse(stdout);
      if (parsed?.error?.message) return formatCommsCompatError(binPath, parsed.error.message);
    } catch {
      // Fall through to stderr / error message
    }
  }
  const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
  return formatCommsCompatError(binPath, stderr || (err instanceof Error ? err.message : String(err)));
}

function execPiCommsSync(binPath, args, env = process.env, timeoutMs = 10_000) {
  const spec = buildCommsSpawnSpec(binPath, args, env);
  return execFileSync(spec.cmd, spec.argv, {
    ...spec.opts,
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function execPiCommsAsync(binPath, args, env = process.env, timeoutMs = 75_000, signal) {
  const spec = buildCommsSpawnSpec(binPath, args, env);
  const { stdout } = await execFileAsync(spec.cmd, spec.argv, {
    ...spec.opts,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    ...(signal ? { signal } : {}),
  });
  return stdout;
}

function parseWindowsListOutput(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || parsed.ok !== true) {
    return {
      available: true,
      brokerOnline: false,
      peers: [],
      leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
      error: parsed?.error?.message || 'Unable to list windows',
    };
  }
  const ls = parsed.leftoverSummary || {};
  return {
    available: true,
    brokerOnline: Boolean(parsed.brokerOnline),
    peers: Array.isArray(parsed.peers) ? parsed.peers : [],
    leftoverSummary: {
      orphanedLiveCount: Number(ls.orphanedLiveCount || 0),
      staleDeadCount: Number(ls.staleDeadCount || 0),
      brokenLinkCount: Number(ls.brokenLinkCount || 0),
    },
    error: null,
  };
}

export function queryCommsWindows(env = process.env, { callerId } = {}) {
  const bin = resolvePiCommsBin(env);
  if (!bin) {
    return {
      available: false,
      brokerOnline: false,
      peers: [],
      leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
      error: 'pi-comms CLI not found',
    };
  }
  const args = ['windows', 'list', '--scope=all', ...(callerId ? [`--caller-id=${callerId}`] : []), '--json'];
  try {
    return parseWindowsListOutput(execPiCommsSync(bin, args, env, 10_000));
  } catch (err) {
    return {
      available: true,
      brokerOnline: false,
      peers: [],
      leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
      error: parseCommsCliError(err, bin),
    };
  }
}

export async function queryCommsWindowsAsync(env = process.env, signal, { callerId } = {}) {
  const bin = resolvePiCommsBin(env);
  if (!bin) {
    return {
      available: false,
      brokerOnline: false,
      peers: [],
      leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
      error: 'pi-comms CLI not found',
    };
  }
  const args = ['windows', 'list', '--scope=all', ...(callerId ? [`--caller-id=${callerId}`] : []), '--json'];
  try {
    const raw = await execPiCommsAsync(bin, args, env, 15_000, signal);
    return parseWindowsListOutput(raw);
  } catch (err) {
    if (signal?.aborted) throw err;
    return {
      available: true,
      brokerOnline: false,
      peers: [],
      leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
      error: parseCommsCliError(err, bin),
    };
  }
}

export async function runCommsWindowAction(action, target, runtime, env = process.env, signal) {
  if (action !== 'wake' && action !== 'stop') {
    throw new Error(`Unsupported Captain's View window action "${action}". Use Main to spawn new windows.`);
  }
  const bin = resolvePiCommsBin(env);
  if (!bin) {
    throw new Error('pi-comms CLI not found. Install pi-comms (>= 0.6.0) first.');
  }
  const args =
    action === 'stop' && target === '--all'
      ? ['windows', 'stop', '--all', '--authority=global', ...(runtime ? [`--runtime=${runtime}`] : []), '--json']
      : ['windows', action, `--target=${target}`, '--authority=global', ...(runtime ? [`--runtime=${runtime}`] : []), '--json'];
  try {
    const raw = await execPiCommsAsync(bin, args, env, 75_000, signal);
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.ok !== true) {
      throw new Error(parsed?.error?.message || `pi-comms windows ${action} failed`);
    }
    return parsed;
  } catch (err) {
    if (signal?.aborted) {
      throw new Error('Cancelled.');
    }
    throw new Error(parseCommsCliError(err));
  }
}

export async function runCommsTakeover({ targets = [], fromOwner, toOwnerId, runtime, env = process.env, signal } = {}) {
  const bin = resolvePiCommsBin(env);
  if (!bin) {
    throw new Error('pi-comms CLI not found. Install pi-comms (>= 0.6.1) first.');
  }
  if (!toOwnerId) {
    throw new Error('Take over requires an active chat session ID.');
  }
  const args = [
    'windows',
    'takeover',
    '--authority=global',
    `--to=${toOwnerId}`,
    ...(fromOwner ? [`--from-owner=${fromOwner}`] : []),
    ...targets.map((t) => `--target=${t}`),
    ...(runtime ? [`--runtime=${runtime}`] : []),
    '--json',
  ];
  try {
    const raw = await execPiCommsAsync(bin, args, env, 30_000, signal);
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.ok !== true) {
      throw new Error(parsed?.error?.message || 'pi-comms windows takeover failed');
    }
    return parsed;
  } catch (err) {
    if (signal?.aborted) throw new Error('Cancelled.');
    throw new Error(parseCommsCliError(err));
  }
}

export async function runCommsCleanup({ mode = 'scan', toOwnerId, runtime, env = process.env, signal } = {}) {
  const bin = resolvePiCommsBin(env);
  if (!bin) {
    throw new Error('pi-comms CLI not found. Install pi-comms (>= 0.6.1) first.');
  }
  const args = [
    'windows',
    'cleanup',
    '--authority=global',
    `--mode=${mode}`,
    ...(toOwnerId ? [`--to=${toOwnerId}`] : []),
    ...(runtime ? [`--runtime=${runtime}`] : []),
    '--json',
  ];
  try {
    const raw = await execPiCommsAsync(bin, args, env, 75_000, signal);
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.ok !== true) {
      throw new Error(parsed?.error?.message || 'pi-comms windows cleanup failed');
    }
    return parsed;
  } catch (err) {
    if (signal?.aborted) throw new Error('Cancelled.');
    throw new Error(parseCommsCliError(err));
  }
}

function loadDetailedSquads({ cwd, all }) {
  const summaries = listSquads({ cwd, all });
  const detailed = [];
  for (const item of summaries) {
    const manifestPath = path.join(item.squadDir, 'squad.json');
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      manifest = null;
    }
    const seats = Array.isArray(manifest?.seats) ? manifest.seats : [];
    const charterPath = manifest?.charter || path.join(item.squadDir, 'CHARTER.md');
    detailed.push({
      ...item,
      charter: charterPath,
      goal: readGoalFromCharter(charterPath),
      seats,
    });
  }
  return detailed;
}

function assembleSnapshot({ cwd, all, windowsInfo, callerId, env = process.env }) {
  const canonicalCwd = canonicalizeWorkspace(cwd);
  const projectIdentity = resolveProjectIdentity(canonicalCwd, env);
  const projectMemory = queryProjectMemory({ cwd: canonicalCwd, env });
  const squads = loadDetailedSquads({ cwd: canonicalCwd, all });
  const allSquads = all ? squads : loadDetailedSquads({ cwd: canonicalCwd, all: true });
  const experts = listExperts(canonicalCwd);
  const formations = listFormations(canonicalCwd);

  const seatOwnerByPeerId = new Map();
  for (const sq of allSquads) {
    if (sq.status === 'finished' || sq.closeout?.closureState === 'complete') continue;
    for (const seat of sq.seats) {
      if (seat.peerId && seat.state !== 'retired' && seat.state !== 'closed') {
        seatOwnerByPeerId.set(seat.peerId, { squad: sq.name, squadDir: sq.squadDir, role: seat.role });
      }
    }
  }

  const enrichedSquads = squads.map((sq) => {
    const rec = reconcileSquadStatus({ squad: sq, windowsInfo, callerId });
    return {
      ...sq,
      windowSummary: rec.windowSummary,
      workSummary: rec.workSummary,
      exceptions: rec.exceptions,
      seats: rec.seats.map((seat) => ({
        ...seat,
        liveStatus:
          seat.liveState === 'online_mine' ||
          seat.liveState === 'online_open' ||
          seat.liveState === 'online_other' ||
          seat.liveState === 'online_orphan'
            ? 'online'
            : seat.liveState === 'closed'
              ? 'closed'
              : seat.liveState === 'retired'
                ? 'retired'
                : seat.liveState === 'saved_offline'
                  ? 'offline'
                  : seat.liveState === 'missing'
                    ? 'missing'
                    : seat.liveState === 'disconnected'
                      ? 'disconnected'
                      : seat.liveState === 'unbound'
                        ? 'unbound'
                        : 'unknown',
        liveManaged: Boolean(seat.livePeer?.managed),
      })),
    };
  });

  const enrichedWindows = windowsInfo.peers.map((w) => {
    const owner = seatOwnerByPeerId.get(w.id);
    return {
      ...w,
      squad: owner?.squad || null,
      squadDir: owner?.squadDir || null,
      role: owner?.role || null,
    };
  });

  return {
    workspace: canonicalCwd,
    projectName: path.basename(canonicalCwd) || canonicalCwd,
    projectKey: projectIdentity.projectKey,
    projectMemory,
    allProjects: Boolean(all),
    squadsHome: getSquadsHome(env),
    squads: enrichedSquads,
    experts: experts.map(({ body, ...meta }) => meta),
    formations,
    windows: {
      available: windowsInfo.available,
      brokerOnline: windowsInfo.brokerOnline,
      error: windowsInfo.error || null,
      leftoverSummary: windowsInfo.leftoverSummary || { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
      items: enrichedWindows,
    },
    guide: GUIDE_DATA,
  };
}

export function buildAdminSnapshot({ cwd = process.cwd(), all = false, env = process.env, callerId } = {}) {
  return assembleSnapshot({ cwd, all, windowsInfo: queryCommsWindows(env, { callerId }), callerId, env });
}

export async function buildAdminSnapshotAsync({ cwd = process.cwd(), all = false, env = process.env, signal, callerId } = {}) {
  const windowsInfo = await queryCommsWindowsAsync(env, signal, { callerId });
  return assembleSnapshot({ cwd, all, windowsInfo, callerId, env });
}

export function renderSquadsTab(snapshot, { interactive = false } = {}) {
  const lines = [
    boxTop(),
    boxLine(tabHeader('squads')),
    boxLine(
      snapshot.allProjects
        ? 'Scope: All projects'
        : `Project: ${snapshot.projectName}${interactive ? '  (press [a] for all projects)' : ''}`
    ),
    boxSep(),
  ];

  if (!snapshot.allProjects && snapshot.projectMemory && (snapshot.projectMemory.totalOpenLooseEnds > 0 || snapshot.projectMemory.totalActiveLessons > 0)) {
    lines.push(boxLine(`Memory: ${snapshot.projectMemory.summary}`));
    lines.push(boxSep());
  }

  if (snapshot.squads.length === 0) {
    lines.push(boxLine('No squads yet in this project.'));
    lines.push(boxLine(''));
    lines.push(boxLine('First time? Try this 30-second test with Main:'));
    for (const wrapped of wrapLines(`"${STARTER_PROMPT}"`, INNER_WIDTH - 2)) {
      lines.push(boxLine(`  ${wrapped}`));
    }
    lines.push(boxLine(''));
    lines.push(boxLine('Or start a team right away:'));
    lines.push(boxLine('  "Assemble a squad called demo with Designer and Backend"'));
  } else {
    snapshot.squads.forEach((sq, idx) => {
      const liveCount = sq.seats.filter((s) => s.state !== 'retired' && s.state !== 'closed' && s.liveStatus === 'online').length;
      const activeSeats = sq.seats.filter((s) => s.state !== 'retired');
      const dot =
        sq.status === 'finished'
          ? '✓'
          : sq.status === 'closeout_incomplete'
            ? '!'
            : sq.status === 'active' || liveCount > 0
              ? '●'
              : '○';
      const statusLabel =
        sq.status === 'finished'
          ? `Finished · ${sq.closeout?.workOutcome || 'archived'}`
          : sq.status === 'closeout_incomplete'
            ? 'Closeout incomplete'
            : sq.status === 'active'
              ? `Active · ${liveCount}/${activeSeats.length} online`
              : sq.status === 'parked'
                ? `Parked · ${activeSeats.length} saved`
                : sq.status === 'retired'
                  ? 'Retired'
                  : `Draft · ${activeSeats.length} seats`;
      lines.push(boxLine(`${dot} ${sq.name}  (${statusLabel})`));
      if (snapshot.allProjects) {
        lines.push(boxLine(`  Checkout: ${sq.workspace}`));
      }
      if (sq.goal) {
        lines.push(boxLine(`  Goal: ${sq.goal}`));
      }
      if (sq.workSummary && sq.workSummary !== `Goal: ${sq.goal}`) {
        lines.push(boxLine(`  Work: ${sq.workSummary}`));
      }
      if (sq.windowSummary) {
        lines.push(boxLine(`  Windows: ${sq.windowSummary}`));
      }
      activeSeats.forEach((seat, seatIdx) => {
        const branch = seatIdx === activeSeats.length - 1 ? '└─' : '├─';
        const app = `[${runtimeLabel(seat.runtime)}]`.padEnd(13);
        const stateText =
          seat.liveState === 'closed' || seat.state === 'closed'
            ? '✓ Closed'
            : seat.liveState === 'retired' || seat.state === 'retired'
              ? '· Retired'
              : seat.liveState === 'online_mine' || seat.liveState === 'online_open'
                ? (seat.busy ? '● Working' : '● Online')
                : seat.liveState === 'online_other'
                  ? `● By ${seat.ownerName || 'other'}`
                  : seat.liveState === 'online_orphan'
                    ? '● No boss'
                    : seat.liveState === 'disconnected'
                      ? '! Disconnected'
                      : seat.liveState === 'missing'
                        ? '! Missing'
                        : seat.liveStatus === 'online'
                          ? '● Online'
                          : seat.liveStatus === 'unknown'
                            ? '? Status unknown'
                            : seat.peerId
                              ? '○ Saved offline'
                              : '· Waiting to open';
        lines.push(boxLine(`  ${branch} ${seat.role.padEnd(11)} ${app} ${stateText}`));
      });
      if (idx < snapshot.squads.length - 1) lines.push(boxLine(''));
    });
  }

  lines.push(boxSep());
  lines.push(
    boxLine(
      interactive
        ? '[1-4] Switch tab   [a] All/Current   [r] Refresh   [q] Quit'
        : 'Tip: pi-squads admin experts | windows | guide'
    )
  );
  lines.push(boxBottom());
  return lines.join('\n');
}

export function renderExpertsTab(snapshot, { interactive = false } = {}) {
  const lines = [boxTop(), boxLine(tabHeader('experts')), boxSep(), boxLine('AVAILABLE EXPERTS')];

  if (snapshot.experts.length === 0) {
    lines.push(boxLine('  (none found)'));
  } else {
    for (const exp of snapshot.experts) {
      const app = `[${runtimeLabel(exp.runtime)}]`.padEnd(13);
      const tag = exp.source === 'bundled' ? '' : ` (${exp.source})`;
      const desc = exp.summary || exp.title;
      lines.push(boxLine(`  ${exp.id.padEnd(18)} ${app} ${desc}${tag}`));
    }
  }

  lines.push(boxLine(''));
  lines.push(boxLine('READY-MADE TEAM PRESETS'));
  if (snapshot.formations.length === 0) {
    lines.push(boxLine('  (none found)'));
  } else {
    for (const form of snapshot.formations) {
      const members = form.seats.map((s) => s.role).join(' + ');
      lines.push(boxLine(`  ${form.name.padEnd(16)} ${members}`));
    }
  }

  lines.push(boxSep());
  lines.push(
    boxLine(
      interactive
        ? '[1-4] Switch tab   [r] Refresh   [q] Quit'
        : 'Read one brief: pi-squads expert <id> · Add: create-expert'
    )
  );
  lines.push(boxBottom());
  return lines.join('\n');
}

export function renderWindowsTab(snapshot, { interactive = false } = {}) {
  const lines = [boxTop(), boxLine(tabHeader('windows')), boxSep()];

  if (!snapshot.windows.available) {
    lines.push(boxLine('pi-comms was not found on this machine yet.'));
    lines.push(boxLine(`Install pi-comms (>= ${MIN_PI_COMMS_VERSION}) to see and control windows here:`));
    lines.push(boxLine('  Pi: pi install npm:pi-comms · Antigravity: pi-comms install'));
  } else if (snapshot.windows.error) {
    lines.push(boxLine('Could not read live windows from pi-comms:'));
    for (const errLine of wrapLines(snapshot.windows.error, INNER_WIDTH - 2)) {
      lines.push(boxLine(`  ${errLine}`));
    }
  } else if (snapshot.windows.items.length === 0) {
    lines.push(
      boxLine(
        `No windows open or saved (${snapshot.windows.brokerOnline ? 'connected' : 'none running yet'}).`
      )
    );
    lines.push(boxLine(''));
    lines.push(boxLine('Try this 30-second test with Main:'));
    for (const wrapped of wrapLines(`"${STARTER_PROMPT}"`, INNER_WIDTH - 2)) {
      lines.push(boxLine(`  ${wrapped}`));
    }
  } else {
    const online = snapshot.windows.items.filter((w) => w.status === 'online');
    const offline = snapshot.windows.items.filter((w) => w.status !== 'online');

    const ls = snapshot.windows.leftoverSummary || {};
    const leftoverCount = (ls.orphanedLiveCount || 0) + (ls.staleDeadCount || 0) + (ls.brokenLinkCount || 0);
    if (leftoverCount > 0) {
      lines.push(
        boxLine(
          `⚠ Leftovers: ${ls.orphanedLiveCount || 0} open without boss, ${(ls.staleDeadCount || 0) + (ls.brokenLinkCount || 0)} stale/broken (run: pi-comms cleanup)`
        )
      );
      lines.push(boxLine(''));
    }

    lines.push(boxLine(`OPEN NOW (${online.length})`));
    if (online.length === 0) {
      lines.push(boxLine('  (none open right now)'));
    } else {
      for (const w of online) {
        const label = (w.name || w.id.slice(0, 8)).padEnd(18);
        const app = `[${runtimeLabel(w.runtime)}]`.padEnd(13);
        const ownerTag =
          w.ownership === 'orphan'
            ? 'No boss'
            : w.ownership === 'mine'
              ? 'This chat'
              : w.ownership === 'other'
                ? `By ${w.ownerName || 'other'}`
                : w.squad
                  ? `Squad: ${w.squad}`
                  : w.managed
                    ? 'Solo teammate'
                    : 'External';
        lines.push(boxLine(`  ● ${label} ${app} ${ownerTag}`));
      }
    }

    lines.push(boxLine(''));
    lines.push(boxLine(`SAVED OFFLINE (${offline.length}) — reopen with memory intact`));
    if (offline.length === 0) {
      lines.push(boxLine('  (none saved offline)'));
    } else {
      for (const w of offline) {
        const label = (w.name || w.id.slice(0, 8)).padEnd(20);
        const app = `[${runtimeLabel(w.runtime)}]`.padEnd(13);
        const owner = w.squad ? `Squad: ${w.squad}` : 'Solo saved';
        lines.push(boxLine(`  ○ ${label} ${app} ${owner}`));
      }
    }
  }

  lines.push(boxSep());
  lines.push(
    boxLine(
      interactive
        ? '[1-4] Switch tab   [r] Refresh   [q] Quit'
        : 'Wake or close anytime: pi-comms windows wake|stop <name>'
    )
  );
  lines.push(boxBottom());
  return lines.join('\n');
}

export function renderGuideTab(_snapshot, { interactive = false } = {}) {
  const lines = [
    boxTop(),
    boxLine(tabHeader('guide')),
    boxSep(),
    boxLine('TRY IT IN 30 SECONDS (say to Main)'),
  ];
  for (const wrapped of wrapLines(`"${GUIDE_DATA.starterPrompt}"`, INNER_WIDTH - 2)) {
    lines.push(boxLine(`  ${wrapped}`));
  }

  lines.push(boxLine(''));
  lines.push(boxLine('PI VS ANTIGRAVITY'));
  for (const note of GUIDE_DATA.platformNotes || []) {
    const wrapped = wrapLines(note, INNER_WIDTH - 4);
    lines.push(boxLine(`  • ${wrapped[0]}`));
    for (const extra of wrapped.slice(1)) {
      lines.push(boxLine(`    ${extra}`));
    }
  }

  lines.push(boxLine(''));
  lines.push(boxLine('KEY TERMS (plain English)'));

  for (const item of GUIDE_DATA.terms) {
    const wrapped = wrapLines(item.meaning, INNER_WIDTH - 14);
    lines.push(boxLine(`  ${item.term.padEnd(11)} ${wrapped[0]}`));
    for (const extra of wrapped.slice(1)) {
      lines.push(boxLine(`  ${''.padEnd(11)} ${extra}`));
    }
  }

  lines.push(boxLine(''));
  lines.push(boxLine('QUICK START'));
  GUIDE_DATA.quickStart.forEach((step, i) => {
    const wrapped = wrapLines(step, INNER_WIDTH - 5);
    lines.push(boxLine(`  ${i + 1}. ${wrapped[0]}`));
    for (const extra of wrapped.slice(1)) {
      lines.push(boxLine(`     ${extra}`));
    }
  });

  lines.push(boxLine(''));
  lines.push(boxLine('WHAT YOU CAN DO & HOW'));
  for (const row of GUIDE_DATA.cheatSheet) {
    const wrapped = wrapLines(`${row.goal}: ${row.say}`, INNER_WIDTH - 4);
    lines.push(boxLine(`  • ${wrapped[0]}`));
    for (const extra of wrapped.slice(1)) {
      lines.push(boxLine(`    ${extra}`));
    }
  }

  lines.push(boxSep());
  lines.push(
    boxLine(
      interactive
        ? '[1-4] Switch tab   [q] Quit'
        : 'Pi: /squads modal · Antigravity: /squads snapshot + ask Main'
    )
  );
  lines.push(boxBottom());
  return lines.join('\n');
}

export function renderAdminView(snapshot, tab = 'squads', opts = {}) {
  const normalized = String(tab || 'squads').toLowerCase();
  if (normalized === 'all') {
    return [
      renderSquadsTab(snapshot, opts),
      renderExpertsTab(snapshot, opts),
      renderWindowsTab(snapshot, opts),
      renderGuideTab(snapshot, opts),
    ].join('\n\n');
  }
  if (normalized === 'experts' || normalized === 'formations' || normalized === '2') {
    return renderExpertsTab(snapshot, opts);
  }
  if (normalized === 'windows' || normalized === 'window' || normalized === '3') {
    return renderWindowsTab(snapshot, opts);
  }
  if (normalized === 'guide' || normalized === 'help' || normalized === 'tutorial' || normalized === '4') {
    return renderGuideTab(snapshot, opts);
  }
  return renderSquadsTab(snapshot, opts);
}

export async function runInteractiveAdmin({ cwd = process.cwd(), all = false, initialTab = 'squads' } = {}) {
  const tabs = ['squads', 'experts', 'windows', 'guide'];
  let activeIdx = Math.max(0, tabs.indexOf(initialTab));
  let showAll = Boolean(all);
  let snapshot = buildAdminSnapshot({ cwd, all: showAll });

  const render = () => {
    process.stdout.write('\x1b[2J\x1b[H');
    process.stdout.write(`${renderAdminView(snapshot, tabs[activeIdx], { interactive: true })}\n`);
  };

  render();

  return new Promise((resolveDone) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdin.setEncoding('utf8');

    const cleanup = () => {
      stdin.off('data', onData);
      if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(Boolean(wasRaw));
      }
      stdin.pause();
      resolveDone(0);
    };

    const onData = (key) => {
      if (key === 'q' || key === 'Q' || key === '\u0003' || key === '\u001b') {
        cleanup();
        return;
      }
      if (key === '1') activeIdx = 0;
      else if (key === '2') activeIdx = 1;
      else if (key === '3') activeIdx = 2;
      else if (key === '4') activeIdx = 3;
      else if (key === '\t' || key === 'l' || key === '\u001b[C') activeIdx = (activeIdx + 1) % tabs.length;
      else if (key === 'h' || key === '\u001b[D') activeIdx = (activeIdx + tabs.length - 1) % tabs.length;
      else if (key === 'a' || key === 'A') {
        showAll = !showAll;
        snapshot = buildAdminSnapshot({ cwd, all: showAll });
      } else if (key === 'r' || key === 'R') {
        snapshot = buildAdminSnapshot({ cwd, all: showAll });
      } else {
        return;
      }
      render();
    };

    stdin.on('data', onData);
  });
}
