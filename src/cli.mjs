import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExpert, listExperts, resolveExpert } from './experts.mjs';
import { listFormations } from './formations.mjs';
import {
  buildAdminSnapshot,
  GUIDE_DATA,
  renderAdminView,
  renderGuideTab,
  runDoctorCheck,
  runInteractiveAdmin,
} from './admin.mjs';
import { canonicalizeWorkspace, getPackageRoot, getSquadsHome } from './paths.mjs';
import {
  addSeat,
  appendSquadLog,
  bindSeats,
  getSquadStatus,
  listSquads,
  parkSquad,
  prepareSquad,
  regroupSquad,
  retireSeat,
} from './squad-store.mjs';

const HELP_TEXT = `pi-squads — Captain's front door for assembling, parking, and regrouping AI squads on pi-comms

Captain's View & Guide:
  pi-squads                                Open the interactive 4-tab Captain's View (in a terminal)
  pi-squads admin [squads|experts|windows|guide|all] [--all] [--cwd <dir>] [--json]
  pi-squads guide [--json]                 Plain-English glossary, 30-second starter test, and cheat sheet
  pi-squads doctor [--cwd <dir>] [--json]  Check pi-comms version, connectivity, and plugin readiness

Experts & Formations:
  pi-squads experts [--cwd <dir>] [--json]
  pi-squads expert <id> [--cwd <dir>] [--json]
  pi-squads create-expert <id> [--title <name>] [--runtime <pi|agy>] [--summary <text>] [--body <text>] [--workspace] [--cwd <dir>] [--json]
  pi-squads formations [--cwd <dir>] [--json]

Squad Lifecycle:
  pi-squads list [--cwd <dir>] [--all] [--json]
  pi-squads prepare <squad> [role:expert | expert ...] [--formation <name>] [--goal <text>]
                    [--runtime <pi|agy | role=pi|agy>] [--model <id | role=id>] [--dry-run] [--cwd <dir>] [--json]
  pi-squads bind <squad> (<role>=<uuid> ... | --role <role> --peer-id <uuid>) [--kickoff-msg-id <id>] [--cwd <dir>] [--json]
  pi-squads status <squad> [--cwd <dir>] [--json]
  pi-squads park <squad> [--note <text>] [--cwd <dir>] [--json]
  pi-squads regroup <squad> [--focus <text>] [--cwd <dir>] [--json]
  pi-squads add <squad> <role:expert | expert> [--role <alias>] [--runtime <pi|agy>] [--model <id>] [--cwd <dir>] [--json]
  pi-squads retire <squad> --role <role> [--reason <text>] [--cwd <dir>] [--json]
  pi-squads log <squad> --who <name> --text <entry> [--cwd <dir>] [--json]
  pi-squads install-agy [--target <plugin-dir>] [--json]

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
  '--title',
  '--summary',
  '--body',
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
    if (rawArg === '--dry-run') {
      flags.dryRun = true;
      continue;
    }
    if (rawArg === '--workspace') {
      flags.workspace = true;
      continue;
    }
    if (rawArg === '--interactive') {
      flags.interactive = true;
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
      if (next === undefined || next.startsWith('-')) {
        throw new Error(`Missing value for ${flagName} (use ${flagName}=<value> for values starting with "-")`);
      }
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

function canonicalizeForOverlap(targetPath) {
  const abs = path.resolve(targetPath);
  const tail = [];
  let cursor = abs;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = fs.existsSync(cursor) ? canonicalizeWorkspace(cursor) : cursor;
  return tail.length ? path.join(realBase, ...tail) : realBase;
}

function isRelativeInside(rel) {
  if (!rel) return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

function pathsOverlap(a, b) {
  const ca = canonicalizeForOverlap(a);
  const cb = canonicalizeForOverlap(b);
  const na = process.platform === 'win32' ? ca.toLowerCase() : ca;
  const nb = process.platform === 'win32' ? cb.toLowerCase() : cb;
  if (na === nb) return true;
  return isRelativeInside(path.relative(na, nb)) || isRelativeInside(path.relative(nb, na));
}

function isOwnedPiSquadsPluginDir(dirPath) {
  const manifestPath = path.join(dirPath, 'plugin.json');
  if (!fs.existsSync(manifestPath)) return false;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return manifest?.name === 'pi-squads';
  } catch {
    return false;
  }
}

function installAntigravityPlugin(targetDir) {
  const pkgRoot = getPackageRoot();
  const dest = targetDir
    ? path.resolve(targetDir)
    : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'pi-squads');

  if (pathsOverlap(pkgRoot, dest)) {
    throw new Error(
      `Refusing to install into "${dest}" because it overlaps the running pi-squads source directory ("${pkgRoot}").`
    );
  }

  // Detect source layout: repo checkout (plugins/antigravity) vs already-installed plugin (plugin.json at root)
  const repoPluginSrc = path.join(pkgRoot, 'plugins', 'antigravity');
  const isRepoLayout = fs.existsSync(path.join(repoPluginSrc, 'plugin.json'));
  const isInstalledLayout = !isRepoLayout && isOwnedPiSquadsPluginDir(pkgRoot);
  if (!isRepoLayout && !isInstalledLayout) {
    throw new Error(`Could not locate Antigravity plugin files under "${pkgRoot}".`);
  }

  if (fs.existsSync(dest)) {
    const entries = fs.readdirSync(dest);
    if (entries.length > 0 && !isOwnedPiSquadsPluginDir(dest)) {
      throw new Error(
        `Refusing to overwrite non-empty directory "${dest}" because it is not an existing pi-squads plugin (missing plugin.json with name "pi-squads"). Pass the exact plugin directory path (e.g. ~/.gemini/config/plugins/pi-squads).`
      );
    }
  }

  const parentDir = path.dirname(dest);
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = path.join(parentDir, `.pi-squads-stage-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  let backupDir = null;

  try {
    fs.mkdirSync(stageDir, { recursive: true });
    if (isRepoLayout) {
      fs.cpSync(repoPluginSrc, stageDir, { recursive: true });
    } else {
      fs.copyFileSync(path.join(pkgRoot, 'plugin.json'), path.join(stageDir, 'plugin.json'));
      fs.cpSync(path.join(pkgRoot, 'skills'), path.join(stageDir, 'skills'), { recursive: true });
    }
    for (const dirName of ['bin', 'src', 'catalog']) {
      fs.cpSync(path.join(pkgRoot, dirName), path.join(stageDir, dirName), { recursive: true });
    }
    const stagedBin = path.join(stageDir, 'bin', 'pi-squads.mjs');
    try {
      fs.chmodSync(stagedBin, 0o755);
    } catch {
      // Ignore on filesystems without POSIX modes
    }

    if (fs.existsSync(dest)) {
      backupDir = path.join(parentDir, `.pi-squads-bak-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
      fs.renameSync(dest, backupDir);
    }
    fs.renameSync(stageDir, dest);
    if (backupDir) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    if (backupDir && fs.existsSync(backupDir) && !fs.existsSync(dest)) {
      fs.renameSync(backupDir, dest);
    }
    throw err;
  }

  return { pluginDir: dest, cliPath: path.join(dest, 'bin', 'pi-squads.mjs') };
}

function writeOut(io, jsonMode, payload, humanText) {
  if (jsonMode) {
    io.stdout(`${JSON.stringify({ ok: true, ...payload }, null, 2)}\n`);
  } else {
    io.stdout(`${humanText.trimEnd()}\n`);
  }
}

const DEFAULT_IO = {
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
};

export async function runCli(argv, io = DEFAULT_IO) {
  let jsonMode = argv.includes('--json');
  try {
    const { positionals, flags } = parseArgs(argv);
    jsonMode = Boolean(flags.json);

    if (flags.help) {
      io.stdout(HELP_TEXT);
      return 0;
    }

    if (positionals.length === 0) {
      const isDefaultTty = io === DEFAULT_IO && process.stdout.isTTY && process.stdin.isTTY && !jsonMode;
      if (isDefaultTty) {
        const cwd = flags.cwd ? canonicalizeWorkspace(flags.cwd) : canonicalizeWorkspace(process.cwd());
        return await runInteractiveAdmin({ cwd, all: Boolean(flags.all), initialTab: 'squads' });
      }
      io.stdout(HELP_TEXT);
      return 0;
    }

    const [cmd, ...rest] = positionals;
    const cwd = flags.cwd ? canonicalizeWorkspace(flags.cwd) : canonicalizeWorkspace(process.cwd());

    if (cmd === 'admin' || cmd === 'ui' || cmd === 'dashboard') {
      const tab = (rest[0] || 'squads').toLowerCase();
      const canInteract =
        (cmd === 'ui' || flags.interactive) && io === DEFAULT_IO && process.stdout.isTTY && process.stdin.isTTY && !jsonMode;
      if (canInteract) {
        return await runInteractiveAdmin({ cwd, all: Boolean(flags.all), initialTab: tab === 'all' ? 'squads' : tab });
      }
      const snapshot = buildAdminSnapshot({ cwd, all: Boolean(flags.all) });
      writeOut(io, jsonMode, { tab, ...snapshot }, renderAdminView(snapshot, tab));
      return 0;
    }

    if (cmd === 'guide' || cmd === 'tutorial' || cmd === 'glossary') {
      writeOut(io, jsonMode, { guide: GUIDE_DATA }, renderGuideTab(null));
      return 0;
    }

    if (cmd === 'doctor' || cmd === 'check') {
      const report = runDoctorCheck({ cwd });
      const lines = [
        `pi-squads doctor — ${report.ready ? 'READY' : 'ACTION NEEDED'}`,
        '',
        `• pi-comms CLI:      ${report.piComms.found ? `${report.piComms.version ? `v${report.piComms.version}` : 'version unknown'} (${report.piComms.path})` : 'NOT FOUND'}`,
        `• Compatibility:     ${report.piComms.compatible ? `OK (>= v${report.minPiCommsVersion})` : `Needs v${report.minPiCommsVersion}+`}`,
        `• Live broker:       ${report.piComms.brokerOnline ? `online (${report.piComms.windowCount} window(s))` : 'not running yet (starts automatically when a chat connects)'}`,
        `• Antigravity:       pi-comms ${report.antigravity.commsPluginInstalled ? `${report.antigravity.commsPluginVersion ? `v${report.antigravity.commsPluginVersion}` : 'installed'}${report.antigravity.commsPluginCompatible ? ' (OK)' : ' (OUTDATED)'}` : 'not installed'} · pi-squads ${report.antigravity.squadsPluginInstalled ? 'installed' : 'not installed'}`,
        `• Squad storage:     ${report.squadsHome}`,
      ];
      if (report.issues.length > 0) {
        lines.push('', 'Fixes needed:');
        for (const issue of report.issues) lines.push(`  - ${issue}`);
      } else {
        lines.push('', 'Try this 30-second test with Main:', `  "${report.starterPrompt}"`);
      }
      writeOut(io, jsonMode, report, lines.join('\n'));
      return report.ready ? 0 : 1;
    }

    if (cmd === 'expert') {
      const [expertId] = rest;
      if (!expertId) throw new Error('Usage: pi-squads expert <id> [--cwd <dir>] [--json]');
      const expert = resolveExpert(cwd, expertId);
      const human = [
        `${expert.title} (${expert.id}) [${expert.runtime === 'pi' ? 'Pi' : 'Antigravity'}] · source: ${expert.source}`,
        ...(expert.summary ? [`Summary: ${expert.summary}`] : []),
        `File: ${expert.filePath}`,
        '',
        expert.body,
      ].join('\n');
      writeOut(io, jsonMode, { expert }, human);
      return 0;
    }

    if (cmd === 'create-expert') {
      const [expertId] = rest;
      if (!expertId) {
        throw new Error(
          'Usage: pi-squads create-expert <id> [--title <name>] [--runtime <pi|agy>] [--summary <text>] [--body <text>] [--workspace]'
        );
      }
      if (flags.hasScopedRuntime) {
        throw new Error('For "create-expert", pass --runtime <pi|agy> directly (without "role=").');
      }
      const created = createExpert({
        cwd,
        id: expertId,
        title: flags.title,
        runtime: flags.runtime || 'pi',
        summary: flags.summary || '',
        body: flags.body || '',
        scope: flags.workspace ? 'workspace' : 'global',
      });
      writeOut(
        io,
        jsonMode,
        { expert: created },
        `Created expert "${created.id}" (${created.title}, ${created.runtime}) at ${created.filePath}`
      );
      return 0;
    }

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
        dryRun: Boolean(flags.dryRun),
      });
      const lines = [
        `${result.dryRun ? '[dry-run] Planned' : 'Prepared'} squad "${result.squad.name}" in ${result.squad.squadDir}`,
        `Charter: ${result.squad.charter}`,
        ...result.spawnSpecs.map((s) => `- ${s.peerName} (${s.expert}, runtime=${s.runtime}) -> ${s.briefPath}`),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'bind') {
      const [squadName, ...pairArgs] = rest;
      if (!squadName) {
        throw new Error('Usage: pi-squads bind <squad> (<role>=<uuid> ... | --role <role> --peer-id <uuid>)');
      }
      const bindings = [];
      if (flags.role || flags.peerId) {
        if (!flags.role || !flags.peerId) {
          throw new Error('Provide both --role and --peer-id (or use <role>=<uuid> positional pairs).');
        }
        bindings.push({ role: flags.role, peerId: flags.peerId, kickoffMessageId: flags.kickoffMsgId });
      }
      for (const pair of pairArgs) {
        const kv = splitKeyValue(pair);
        if (!kv || !kv[0] || !kv[1]) {
          throw new Error(`Invalid bind argument "${pair}". Expected "<role>=<uuid>".`);
        }
        bindings.push({ role: kv[0], peerId: kv[1] });
      }
      const result = bindSeats({ cwd, squadName, bindings });
      const summary = result.boundSeats.map((s) => `${s.peerName} -> ${s.peerId}`).join(', ');
      writeOut(io, jsonMode, result, `Bound ${summary} (squad status: ${result.squad.status})`);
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
      const header =
        result.squad.status !== 'parked'
          ? `Squad "${result.squad.name}" has no bound seats to park (status: ${result.squad.status}).`
          : result.alreadyParked
            ? `Squad "${result.squad.name}" is already parked (${result.seatsToStop.length} bound seat(s) listed for stop verification).`
            : `Marked squad "${result.squad.name}" as parked.`;
      const lines = [
        header,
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
      const [squadName, expertId, ...extra] = rest;
      if (!squadName || !expertId) throw new Error('Usage: pi-squads add <squad> <expert> [--role <alias>]');
      if (extra.length > 0) {
        throw new Error(`Unexpected extra arguments to "add": ${extra.join(' ')}. Add one seat per call.`);
      }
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
          ? `Seat "${result.seat.role}" is already retired.${result.stopTarget ? ` (Stop id=${result.stopTarget.peerId} if still running.)` : ''}`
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
