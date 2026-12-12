import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listExperts } from './experts.mjs';
import { listFormations } from './formations.mjs';
import { canonicalizeWorkspace, getPackageRoot, getSquadsHome } from './paths.mjs';
import {
  addSeat,
  appendSquadLog,
  bindSeat,
  getSquadStatus,
  listSquads,
  parkSquad,
  prepareSquad,
  regroupSquad,
  retireSeat,
} from './squad-store.mjs';

const HELP_TEXT = `pi-squads — Assemble, park, and regroup teams of AI experts on top of pi-comms

Usage:
  pi-squads experts [--cwd <dir>] [--json]
  pi-squads formations [--cwd <dir>] [--json]
  pi-squads list [--cwd <dir>] [--all] [--json]
  pi-squads prepare <squad> [role:expert | expert ...] [--formation <name>] [--goal <text>]
                    [--runtime <pi|agy | role=pi|agy>] [--model <id | role=id>] [--cwd <dir>] [--json]
  pi-squads bind <squad> --role <role> --peer-id <uuid> [--kickoff-msg-id <id>] [--cwd <dir>] [--json]
  pi-squads status <squad> [--cwd <dir>] [--json]
  pi-squads park <squad> [--note <text>] [--cwd <dir>] [--json]
  pi-squads regroup <squad> [--focus <text>] [--cwd <dir>] [--json]
  pi-squads add <squad> <role:expert | expert> [--role <alias>] [--runtime <pi|agy>] [--model <id>] [--cwd <dir>] [--json]
  pi-squads retire <squad> --role <role> [--reason <text>] [--cwd <dir>] [--json]
  pi-squads log <squad> --who <name> --text <entry> [--cwd <dir>] [--json]
  pi-squads install-agy [--target <dir>] [--json]

Storage:
  Private global home defaults to ~/.pi-squads (override via PI_SQUADS_HOME).
  Working folders (Git repos, SharePoint mirrors) are never modified by squad state.
`;

const VALUE_FLAGS = new Set([
  '--cwd',
  '--formation',
  '--goal',
  '--role',
  '--peer-id',
  '--kickoff-msg-id',
  '--note',
  '--focus',
  '--reason',
  '--who',
  '--text',
  '--target',
]);

function splitKeyValue(raw) {
  const idx = raw.indexOf('=');
  if (idx === -1) return null;
  return [raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()];
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {
    runtimeMap: {},
    modelMap: {},
  };

  for (let i = 0; i < argv.length; i += 1) {
    const rawArg = argv[i];
    if (rawArg === '--help' || rawArg === '-h') {
      flags.help = true;
      continue;
    }
    if (rawArg === '--json') {
      flags.json = true;
      continue;
    }
    if (rawArg === '--all') {
      flags.all = true;
      continue;
    }

    let flagName = rawArg;
    let inlineValue;
    if (rawArg.startsWith('--') && rawArg.includes('=')) {
      const eqIdx = rawArg.indexOf('=');
      flagName = rawArg.slice(0, eqIdx);
      inlineValue = rawArg.slice(eqIdx + 1);
    }

    const readValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined) throw new Error(`Missing value for ${flagName}`);
      i += 1;
      return next;
    };

    if (VALUE_FLAGS.has(flagName)) {
      const value = readValue();
      const key = flagName.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      flags[key] = value;
    } else if (flagName === '--runtime') {
      const value = readValue();
      const kv = splitKeyValue(value);
      if (kv) {
        flags.runtimeMap[kv[0]] = kv[1];
        flags.hasScopedRuntime = true;
      } else {
        flags.runtime = value.trim();
        flags.runtimeMap['*'] = value.trim();
      }
    } else if (flagName === '--model') {
      const value = readValue();
      const kv = splitKeyValue(value);
      if (kv) {
        flags.modelMap[kv[0]] = kv[1];
        flags.hasScopedModel = true;
      } else {
        flags.model = value.trim();
        flags.modelMap['*'] = value.trim();
      }
    } else if (rawArg.startsWith('-')) {
      throw new Error(`Unknown flag: ${rawArg}`);
    } else {
      positionals.push(rawArg);
    }
  }

  return { positionals, flags };
}

function installAntigravityPlugin(targetDir) {
  const pkgRoot = getPackageRoot();
  const dest = targetDir
    ? path.resolve(targetDir)
    : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'pi-squads');
  const pluginSrc = path.join(pkgRoot, 'plugins', 'antigravity');

  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(pluginSrc, dest, { recursive: true });
  for (const dirName of ['bin', 'src', 'catalog']) {
    fs.cpSync(path.join(pkgRoot, dirName), path.join(dest, dirName), { recursive: true });
  }
  const binPath = path.join(dest, 'bin', 'pi-squads.mjs');
  try {
    fs.chmodSync(binPath, 0o755);
  } catch {
    // Ignore chmod failures on filesystems that do not support POSIX modes
  }
  return { pluginDir: dest, cliPath: binPath };
}

function writeOut(io, jsonMode, payload, humanText) {
  if (jsonMode) {
    io.stdout(`${JSON.stringify({ ok: true, ...payload }, null, 2)}\n`);
  } else {
    io.stdout(`${humanText.trimEnd()}\n`);
  }
}

export async function runCli(
  argv,
  io = {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  }
) {
  let jsonMode = argv.includes('--json');
  try {
    const { positionals, flags } = parseArgs(argv);
    jsonMode = Boolean(flags.json);

    if (flags.help || positionals.length === 0) {
      io.stdout(HELP_TEXT);
      return 0;
    }

    const [cmd, ...rest] = positionals;
    const cwd = flags.cwd ? canonicalizeWorkspace(flags.cwd) : canonicalizeWorkspace(process.cwd());

    if (cmd === 'experts') {
      const experts = listExperts(cwd).map(({ body, ...meta }) => meta);
      const lines = experts.map(
        (e) => `- ${e.id} [${e.runtime}] (${e.source}): ${e.title}${e.summary ? ` — ${e.summary}` : ''}`
      );
      writeOut(io, jsonMode, { home: getSquadsHome(), workspace: cwd, experts }, lines.join('\n') || '(no experts)');
      return 0;
    }

    if (cmd === 'formations') {
      const formations = listFormations(cwd);
      const lines = formations.map(
        (f) => `- ${f.name} (${f.source}): ${f.description} [${f.seats.map((s) => `${s.role}:${s.expert}`).join(', ')}]`
      );
      writeOut(io, jsonMode, { workspace: cwd, formations }, lines.join('\n') || '(no formations)');
      return 0;
    }

    if (cmd === 'list') {
      const squads = listSquads({ cwd, all: Boolean(flags.all) });
      const lines = squads.map(
        (s) => `- ${s.name} [${s.status}] (${s.activeSeats}/${s.totalSeats} active) — ${s.workspace}`
      );
      writeOut(io, jsonMode, { workspace: cwd, squads }, lines.join('\n') || '(no squads saved)');
      return 0;
    }

    if (cmd === 'prepare') {
      const [squadName, ...expertSpecs] = rest;
      if (!squadName) throw new Error('Usage: pi-squads prepare <squad> [experts...] [--formation <name>]');
      const result = prepareSquad({
        cwd,
        squadName,
        expertSpecs,
        formationName: flags.formation,
        goal: flags.goal || '',
        runtimeOverrides: flags.runtimeMap,
        modelOverrides: flags.modelMap,
      });
      const lines = [
        `Prepared squad "${result.squad.name}" in ${result.squad.squadDir}`,
        `Charter: ${result.squad.charter}`,
        ...result.spawnSpecs.map((s) => `- ${s.peerName} (${s.expert}, runtime=${s.runtime}) -> ${s.briefPath}`),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'bind') {
      const [squadName] = rest;
      if (!squadName || !flags.role || !flags.peerId) {
        throw new Error('Usage: pi-squads bind <squad> --role <role> --peer-id <uuid> [--kickoff-msg-id <id>]');
      }
      const result = bindSeat({
        cwd,
        squadName,
        role: flags.role,
        peerId: flags.peerId,
        kickoffMessageId: flags.kickoffMsgId,
      });
      writeOut(
        io,
        jsonMode,
        result,
        `Bound ${result.seat.peerName} -> ${result.seat.peerId} (squad status: ${result.squad.status})`
      );
      return 0;
    }

    if (cmd === 'status') {
      const [squadName] = rest;
      if (!squadName) throw new Error('Usage: pi-squads status <squad>');
      const result = getSquadStatus({ cwd, squadName });
      const lines = [
        `Squad "${result.squad.name}" [${result.squad.status}] (${result.squad.workspace})`,
        `Charter: ${result.squad.charter}`,
        ...result.squad.seats.map(
          (s) => `- ${s.role} (${s.expert}/${s.runtime}) [${s.state}] peer=${s.peerName} id=${s.peerId || 'unbound'}`
        ),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'park') {
      const [squadName] = rest;
      if (!squadName) throw new Error('Usage: pi-squads park <squad> [--note <text>]');
      const result = parkSquad({ cwd, squadName, note: flags.note || '' });
      const lines = [
        result.alreadyParked
          ? `Squad "${result.squad.name}" is already parked.`
          : `Marked squad "${result.squad.name}" as parked.`,
        ...result.seatsToStop.map((s) => `- stop ${s.peerName} (${s.runtime}, id=${s.peerId})`),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'regroup') {
      const [squadName] = rest;
      if (!squadName) throw new Error('Usage: pi-squads regroup <squad> [--focus <text>]');
      const result = regroupSquad({ cwd, squadName, focus: flags.focus || '' });
      const lines = [
        `Regrouping squad "${result.squad.name}" (${result.seatsToWake.length} seat(s) to wake, ${result.pendingSeats.length} pending):`,
        ...result.seatsToWake.map((s) => `- wake ${s.peerName} (${s.runtime}, id=${s.peerId})`),
        ...result.pendingSeats.map((s) => `- pending ${s.peerName} (${s.runtime}, not yet bound)`),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'add') {
      const [squadName, expertId] = rest;
      if (!squadName || !expertId) throw new Error('Usage: pi-squads add <squad> <expert> [--role <alias>]');
      if (flags.hasScopedRuntime) {
        throw new Error('For "add", pass --runtime <pi|agy> directly (without "role=").');
      }
      if (flags.hasScopedModel) {
        throw new Error('For "add", pass --model <id> directly (without "role=").');
      }
      const result = addSeat({
        cwd,
        squadName,
        expertId,
        role: flags.role,
        runtime: flags.runtime,
        model: flags.model,
      });
      writeOut(
        io,
        jsonMode,
        result,
        `Added seat "${result.seat.role}" (${result.seat.peerName}, ${result.seat.runtime}) -> ${result.seat.briefPath}`
      );
      return 0;
    }

    if (cmd === 'retire') {
      const [squadName] = rest;
      if (!squadName || !flags.role) throw new Error('Usage: pi-squads retire <squad> --role <role> [--reason <text>]');
      const result = retireSeat({ cwd, squadName, role: flags.role, reason: flags.reason || '' });
      writeOut(
        io,
        jsonMode,
        result,
        result.alreadyRetired
          ? `Seat "${result.seat.role}" is already retired.`
          : `Retired seat "${result.seat.role}" (${result.seat.peerName})${result.stopTarget ? ` — stop id=${result.stopTarget.peerId}` : ''}`
      );
      return 0;
    }

    if (cmd === 'log') {
      const [squadName] = rest;
      if (!squadName || !flags.text) throw new Error('Usage: pi-squads log <squad> --who <name> --text <entry>');
      const result = appendSquadLog({ cwd, squadName, who: flags.who || 'Main', text: flags.text });
      writeOut(io, jsonMode, result, result.entry);
      return 0;
    }

    if (cmd === 'install-agy') {
      const result = installAntigravityPlugin(flags.target);
      writeOut(
        io,
        jsonMode,
        result,
        `Installed self-contained Antigravity plugin to ${result.pluginDir} (CLI: ${result.cliPath})`
      );
      return 0;
    }

    throw new Error(`Unknown command "${cmd}". Run "pi-squads --help" for usage.`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      io.stdout(`${JSON.stringify({ ok: false, error: { code: 'CLI_ERROR', message } }, null, 2)}\n`);
    } else {
      io.stderr(`Error: ${message}\n`);
    }
    return 1;
  }
}
