import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addExpertTip,
  createExpert,
  listExpertSelectionIndex,
  listExperts,
  resolveExpert,
  restoreExpert,
  retireExpert,
  upsertProjectOverride,
} from './experts.mjs';
import { createFormation, listFormations } from './formations.mjs';
import { loadHousePlaybook, saveHousePlaybook } from './playbook.mjs';
import {
  buildAdminSnapshot,
  GUIDE_DATA,
  queryCommsWindows,
  renderAdminView,
  renderGuideTab,
  runDoctorCheck,
  runInteractiveAdmin,
} from './admin.mjs';
import {
  listProjectMemories,
  queryProjectMemory,
  recordLessons,
  recordLooseEnds,
  replaceLesson,
  resolveLooseEnd,
  retireLesson,
} from './memory.mjs';
import {
  canonicalizeWorkspace,
  getPackageRoot,
  getSquadsHome,
  reconnectProjectMemory,
} from './paths.mjs';
import {
  addSeat,
  appendSquadLog,
  beginFinish,
  bindSeats,
  createCheckpoint,
  getSquadStatus,
  listSquads,
  parkSquad,
  planFinish,
  prepareSquad,
  recordFinishReceipts,
  recordSeatReceipts,
  regroupSquad,
  retireSeat,
} from './squad-store.mjs';

const HELP_TEXT = `pi-squads — Captain's front door for assembling, parking, and regrouping AI squads on pi-comms

Captain's View & Guide:
  pi-squads                                Open the interactive 4-tab Captain's View (in a terminal)
  pi-squads admin [squads|experts|windows|guide|all] [--all] [--cwd <dir>] [--json]
  pi-squads guide [--json]                 Plain-English glossary, 30-second starter test, and cheat sheet
  pi-squads doctor [--cwd <dir>] [--json]  Check pi-comms version, connectivity, and plugin readiness

Experts, Presets & Playbook:
  pi-squads experts [--index] [--include-retired] [--cwd <dir>] [--json]
  pi-squads expert <id> [--cwd <dir>] [--json]
  pi-squads create-expert <id> [--title <name>] [--group <slug>] [--runtime <pi|agy>] [--summary <text>] [--pick-me <text>] [--body <text>] [--workspace] [--cwd <dir>] [--json]
  pi-squads retire-expert <id> [--reason <text>] [--cwd <dir>] [--json]
  pi-squads restore-expert <id> [--cwd <dir>] [--json]
  pi-squads override-expert <id> [--section <quality|limits|handback|fieldTips|guides> --action <add|replace> [--item <text>]...] [--runtime <pi|agy>] [--model <id>] [--cwd <dir>] [--json]
  pi-squads add-tip <id> <text> [--scope <project|global>] [--cwd <dir>] [--json]
  pi-squads playbook [show|set] [--must <rule>]... [--default <rule>]... [--json]
  pi-squads formations [--cwd <dir>] [--json]
  pi-squads create-formation <name> <role:expert|expert ...> [--description <text>] [--scope <global|project>] [--cwd <dir>] [--json]

Squad Lifecycle:
  pi-squads list [--cwd <dir>] [--all] [--json]
  pi-squads prepare <squad> [role:expert | expert ...] [--formation <name>] [--goal <text>]
                    [--done-when <text>] [--out-of-bounds <text>] [--area <slug>]
                    [--runtime <pi|agy | role=pi|agy>] [--model <id | role=id>] [--dry-run] [--cwd <dir>] [--json]
  pi-squads bind <squad> (<role>=<uuid> ... | --role <role> --peer-id <uuid>) [--kickoff-msg-id <id>] [--cwd <dir>] [--json]
  pi-squads status <squad> [--no-live] [--caller-id <uuid>] [--cwd <dir>] [--json]
  pi-squads checkpoint <squad> [--summary <text>] [--done <text>]... [--in-progress <text>]...
                       [--question <text>]... [--loose-end <text>]... [--lesson <text>]... [--cwd <dir>] [--json]
  pi-squads finish <squad> [--preview] [--outcome <met|partial|unverified>] [--summary <text>]
                   [--change <text>]... [--loose-end <text>]... [--lesson <text>]... [--uncertainty <text>]
                   [--confirmed <role1,role2>] [--no-live] [--caller-id <uuid>] [--cwd <dir>] [--json]
  pi-squads finish-confirm <squad> (<role>=<closed|already_closed|failed|unknown> ...) [--cwd <dir>] [--json]
  pi-squads park <squad> [--note <text>] [--plan] [--cwd <dir>] [--json]
  pi-squads regroup <squad> [--focus <text>] [--plan] [--cwd <dir>] [--json]
  pi-squads receipts <squad> --op <park|regroup> (<role>=<outcome> ...) [--cwd <dir>] [--json]
  pi-squads add <squad> <role:expert | expert> [--role <alias>] [--runtime <pi|agy>] [--model <id>] [--cwd <dir>] [--json]
  pi-squads retire <squad> --role <role> [--reason <text>] [--cwd <dir>] [--json]
  pi-squads log <squad> --who <name> --text <entry> [--cwd <dir>] [--json]

Per-Project Long-Term Memory:
  pi-squads memory [show] [--area <slug>] [--all] [--cwd <dir>] [--json]
  pi-squads memory loose-end <text> [--area <slug>] [--owner <name>] [--done-when <text>] [--link <LE-ID>] [--cwd <dir>] [--json]
  pi-squads memory resolve <LE-ID> [--status <done|dropped>] [--note <text>] [--cwd <dir>] [--json]
  pi-squads memory lesson <text> [--when <text>] [--area <slug>] [--cwd <dir>] [--json]
  pi-squads memory retire-lesson <LS-ID> [--reason <text>] [--cwd <dir>] [--json]
  pi-squads memory replace-lesson <LS-ID> <new-text> [--when <text>] [--area <slug>] [--cwd <dir>] [--json]
  pi-squads memory projects [--json]
  pi-squads memory reconnect <project-key> [--cwd <dir>] [--json]

Setup:
  pi-squads install-agy [--target <plugin-dir>] [--json]

Storage:
  Private global home defaults to ~/.pi-squads (override via PI_SQUADS_HOME).
  Working folders (Git repos, SharePoint mirrors) are never modified by squad state.
`;

const VALUE_FLAGS = new Set([
  '--cwd',
  '--formation',
  '--goal',
  '--done-when',
  '--out-of-bounds',
  '--area',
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
  '--outcome',
  '--uncertainty',
  '--confirmed',
  '--caller-id',
  '--op',
  '--owner',
  '--status',
  '--when',
  '--link',
  '--group',
  '--pick-me',
  '--section',
  '--action',
  '--scope',
  '--description',
]);

const MULTI_VALUE_FLAGS = new Set([
  '--done',
  '--in-progress',
  '--question',
  '--change',
  '--loose-end',
  '--lesson',
  '--item',
  '--must',
  '--default',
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
    if (rawArg === '--preview') {
      flags.preview = true;
      continue;
    }
    if (rawArg === '--plan') {
      flags.plan = true;
      continue;
    }
    if (rawArg === '--closed') {
      flags.closed = true;
      continue;
    }
    if (rawArg === '--index') {
      flags.index = true;
      continue;
    }
    if (rawArg === '--include-retired') {
      flags.includeRetired = true;
      continue;
    }
    if (rawArg === '--overwrite') {
      flags.overwrite = true;
      continue;
    }
    if (rawArg === '--no-live') {
      flags.noLive = true;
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
    } else if (MULTI_VALUE_FLAGS.has(flagName)) {
      const value = readValue();
      const key = flagName.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (!Array.isArray(flags[key])) flags[key] = [];
      flags[key].push(value);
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
      const snapshot = buildAdminSnapshot({ cwd, all: Boolean(flags.all), callerId: flags.callerId });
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
        `• Catalog & presets: ${report.catalogHealth.ok ? 'OK' : `${report.catalogHealth.issues.length} issue(s)`}${report.catalogHealth.playbookExists ? ` · House Playbook (${report.catalogHealth.mustRuleCount} MUST, ${report.catalogHealth.defaultRuleCount} default)` : ''}`,
      ];
      if (report.warnings?.length > 0) {
        lines.push('', 'Warnings:');
        for (const w of report.warnings) lines.push(`  ! ${w}`);
      }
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
      const expert = resolveExpert(cwd, expertId, { allowRetired: Boolean(flags.includeRetired) });
      const human = [
        `${expert.title} (${expert.id}) [${expert.runtime === 'pi' ? 'Pi' : 'Antigravity'}] · group: ${expert.group} · status: ${expert.status} · source: ${expert.effectiveSource || expert.source}`,
        ...(expert.pickMe ? [`Pick me: ${expert.pickMe}`] : []),
        ...(expert.summary && expert.summary !== expert.pickMe ? [`Summary: ${expert.summary}`] : []),
        `File: ${expert.filePath}${expert.overridePath ? ` + override: ${expert.overridePath}` : ''}`,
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
          'Usage: pi-squads create-expert <id> [--title <name>] [--group <slug>] [--runtime <pi|agy>] [--summary <text>] [--pick-me <text>] [--body <text>] [--workspace]'
        );
      }
      if (flags.hasScopedRuntime) {
        throw new Error('For "create-expert", pass --runtime <pi|agy> directly (without "role=").');
      }
      const created = createExpert({
        cwd,
        id: expertId,
        title: flags.title,
        group: flags.group || 'general',
        runtime: flags.runtime || 'pi',
        summary: flags.summary || '',
        pickMe: flags.pickMe || '',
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

    if (cmd === 'retire-expert') {
      const [expertId] = rest;
      if (!expertId) throw new Error('Usage: pi-squads retire-expert <id> [--reason <text>] [--cwd <dir>] [--json]');
      const retired = retireExpert({ cwd, id: expertId, reason: flags.reason || '' });
      writeOut(io, jsonMode, { expert: retired }, `Retired expert "${retired.id}" (${retired.filePath}) — bundled fallback suppressed.`);
      return 0;
    }

    if (cmd === 'restore-expert') {
      const [expertId] = rest;
      if (!expertId) throw new Error('Usage: pi-squads restore-expert <id> [--cwd <dir>] [--json]');
      const restored = restoreExpert({ cwd, id: expertId });
      writeOut(io, jsonMode, { expert: restored }, `Restored expert "${restored.id}" (status: ${restored.status}).`);
      return 0;
    }

    if (cmd === 'override-expert') {
      const [expertId] = rest;
      if (!expertId) {
        throw new Error(
          'Usage: pi-squads override-expert <id> [--section <quality|limits|handback|fieldTips|guides> --action <add|replace> [--item <text>]...] [--runtime <pi|agy>] [--model <id>]'
        );
      }
      const res = upsertProjectOverride({
        cwd,
        expertId,
        section: flags.section,
        action: flags.action,
        items: flags.item || [],
        runtime: flags.runtime,
        model: flags.model,
        status: flags.status,
      });
      writeOut(
        io,
        jsonMode,
        res,
        `Saved project override for "${expertId}" in project ${res.projectKey} (${res.filePath}).`
      );
      return 0;
    }

    if (cmd === 'add-tip') {
      const [expertId, ...tipWords] = rest;
      const tipText = tipWords.join(' ').trim() || flags.text || '';
      if (!expertId || !tipText) {
        throw new Error('Usage: pi-squads add-tip <expert-id> <tip text> [--scope <project|global>] [--cwd <dir>] [--json]');
      }
      const res = addExpertTip({ cwd, expertId, tip: tipText, scope: flags.scope || 'project' });
      const msg = res.atCap
        ? res.message
        : `Added approved field tip to "${expertId}" (${res.scope} scope).`;
      writeOut(io, jsonMode, res, msg);
      return res.atCap ? 2 : 0;
    }

    if (cmd === 'playbook') {
      const sub = (rest[0] || 'show').toLowerCase();
      if (sub === 'show') {
        const pb = loadHousePlaybook();
        const lines = pb.exists
          ? [
              `House Playbook (${pb.filePath})`,
              '',
              `MUST Rules (${pb.mustRules.length}):`,
              ...(pb.mustRules.length ? pb.mustRules.map((r) => `  - ${r}`) : ['  (none)']),
              '',
              `House Defaults (${pb.houseDefaults.length}):`,
              ...(pb.houseDefaults.length ? pb.houseDefaults.map((r) => `  - ${r}`) : ['  (none)']),
            ]
          : [`No House Playbook configured yet (${pb.filePath}). Set one with "pi-squads playbook set --must ... --default ...".`];
        writeOut(io, jsonMode, { playbook: pb }, lines.join('\n'));
        return 0;
      }
      if (sub === 'set') {
        const pb = saveHousePlaybook({ mustRules: flags.must || [], houseDefaults: flags.default || [] });
        writeOut(
          io,
          jsonMode,
          { playbook: pb },
          `Saved House Playbook (${pb.mustRules.length} MUST rule(s), ${pb.houseDefaults.length} default(s)) at ${pb.filePath}.`
        );
        return 0;
      }
      throw new Error(`Unknown playbook action "${sub}". Use "show" or "set".`);
    }

    if (cmd === 'experts') {
      if (flags.index) {
        const index = listExpertSelectionIndex(cwd);
        const lines = index.map((e) => `- ${e.id} (${e.name}): ${e.pickMe}`);
        writeOut(io, jsonMode, { home: getSquadsHome(), workspace: cwd, experts: index }, lines.join('\n') || '(no experts)');
        return 0;
      }
      const experts = listExperts(cwd, { includeRetired: Boolean(flags.includeRetired) }).map(({ body, ...meta }) => meta);
      const lines = experts.map(
        (e) =>
          `- ${e.id} [${e.runtime}${e.status === 'retired' ? ', retired' : ''}] (${e.effectiveSource || e.source}): ${e.title}${e.summary ? ` — ${e.summary}` : ''}`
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

    if (cmd === 'create-formation') {
      const [formName, ...seatArgs] = rest;
      if (!formName || seatArgs.length === 0) {
        throw new Error(
          'Usage: pi-squads create-formation <name> <role:expert|expert ...> [--description <text>] [--scope <global|project>] [--overwrite]'
        );
      }
      const seats = seatArgs.map((raw) => {
        const colonIdx = raw.indexOf(':');
        const role = colonIdx !== -1 ? raw.slice(0, colonIdx).trim() : raw.trim();
        const expert = colonIdx !== -1 ? raw.slice(colonIdx + 1).trim() : raw.trim();
        const perSeatRuntime = flags.runtimeMap[role] ?? flags.runtimeMap[expert];
        const globalRuntime = flags.runtimeMap['*'];
        const seatRuntime = perSeatRuntime ?? globalRuntime;
        const perSeatModel = flags.modelMap[role] ?? flags.modelMap[expert];
        const globalModel = flags.modelMap['*'];
        // Never persist a launch-wide model onto a seat whose per-seat runtime switched apps!
        const seatModel =
          perSeatModel ?? (globalModel && (!globalRuntime || !perSeatRuntime || perSeatRuntime === globalRuntime) ? globalModel : undefined);
        return {
          role,
          expert,
          ...(seatRuntime ? { runtime: seatRuntime } : {}),
          ...(seatModel ? { model: seatModel } : {}),
        };
      });
      const created = createFormation({
        cwd,
        name: formName,
        description: flags.description || '',
        seats,
        scope: flags.scope || 'global',
        overwrite: Boolean(flags.overwrite),
      });
      writeOut(
        io,
        jsonMode,
        { formation: created },
        `Saved team preset "${created.name}" (${created.source}, ${created.seats.length} seat(s)) at ${created.filePath}.`
      );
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
        doneWhen: flags.doneWhen || '',
        outOfBounds: flags.outOfBounds || '',
        area: flags.area || 'general',
        runtimeOverrides: flags.runtimeMap,
        modelOverrides: flags.modelMap,
        dryRun: Boolean(flags.dryRun),
      });
      const lines = [
        `${result.dryRun ? '[dry-run] Planned' : 'Prepared'} squad "${result.squad.name}" in ${result.squad.squadDir}`,
        `Charter: ${result.squad.charter}`,
        ...(result.memoryBrief && (result.memoryBrief.totalOpenLooseEnds > 0 || result.memoryBrief.totalActiveLessons > 0)
          ? [`Memory (${result.memoryBrief.projectKey}): ${result.memoryBrief.summary}`]
          : []),
        ...(result.playbookConflicts?.length
          ? ['House MUST Rule Conflicts (confirm before launching):', ...result.playbookConflicts.map((c) => `  ! ${c.reason}`)]
          : []),
        ...(result.modelCompatibilityNotes?.length
          ? ['Model Compatibility Notes:', ...result.modelCompatibilityNotes.map((n) => `  - ${n}`)]
          : []),
        ...result.spawnSpecs.map((s) => `- ${s.peerName} (${s.expert}, runtime=${s.runtime}) -> ${s.frozenBriefPath}`),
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
      if (!squadName) throw new Error('Usage: pi-squads status <squad> [--no-live] [--caller-id <uuid>]');
      const windowsInfo = flags.noLive ? null : queryCommsWindows(process.env, { callerId: flags.callerId });
      const result = getSquadStatus({ cwd, squadName, windowsInfo, callerId: flags.callerId });
      const lines = [
        `Squad "${result.squad.name}" [${result.squad.status}] (${result.squad.workspace})`,
        `Work:    ${result.workSummary}`,
        `Windows: ${result.windowSummary}`,
        `Charter: ${result.squad.charter}`,
        ...result.squad.seats.map(
          (s) =>
            `- ${s.role} (${s.expert}/${s.runtime}) [${s.state}${s.liveState ? ` / live:${s.liveState}` : ''}] peer=${s.peerName} id=${s.peerId || 'unbound'}`
        ),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'checkpoint') {
      const [squadName] = rest;
      if (!squadName) throw new Error('Usage: pi-squads checkpoint <squad> [--summary <text>] [--done <text>]... [--loose-end <text>]...');
      const parseLooseEndFlag = (raw) => {
        const trimmed = raw.trim();
        if (trimmed.startsWith('{')) {
          try {
            return JSON.parse(trimmed);
          } catch {
            // fall through to plain text
          }
        }
        const idMatch = /^(LE-\d+)\s*:\s*(.+)$/i.exec(trimmed);
        if (idMatch) {
          return { id: idMatch[1].toUpperCase(), text: idMatch[2].trim(), ...(flags.area ? { area: flags.area } : {}) };
        }
        return { text: trimmed, ...(flags.area ? { area: flags.area } : {}) };
      };
      const result = createCheckpoint({
        cwd,
        squadName,
        summary: flags.summary || '',
        completed: flags.done || [],
        inProgress: flags.inProgress || [],
        openQuestions: flags.question || [],
        looseEnds: (flags.looseEnd || []).map(parseLooseEndFlag),
        approvedLessons: (flags.lesson || []).map((t) => ({ text: t, ...(flags.area ? { area: flags.area } : {}) })),
        author: flags.who || 'Main',
      });
      const lines = [
        `Saved checkpoint ${result.checkpoint.checkpointId} for squad "${result.squad.name}" (nextAction: continue — windows kept open).`,
        `File: ${result.checkpoint.filePath}`,
        ...(result.checkpoint.looseEnds.length
          ? [`Loose ends tracked (${result.checkpoint.looseEnds.length}): ${result.checkpoint.looseEnds.map((l) => `${l.id} (${l.text})`).join('; ')}`]
          : []),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'finish') {
      const [squadName] = rest;
      if (!squadName) throw new Error('Usage: pi-squads finish <squad> [--preview] [--outcome <met|partial|unverified>] [--summary <text>]');
      const windowsInfo = flags.noLive ? null : queryCommsWindows(process.env, { callerId: flags.callerId });
      if (flags.preview) {
        const confirmedRoles = flags.confirmed ? flags.confirmed.split(',').map((s) => s.trim()).filter(Boolean) : [];
        const plan = planFinish({ cwd, squadName, windowsInfo, callerId: flags.callerId, confirmedRoles });
        const lines = plan.retryMode
          ? [
              `Closeout retry preview for "${plan.squad.name}" (${plan.existingCloseout.closeoutId}):`,
              ...plan.remainingStops.map((s) => `- still needs close: ${s.peerName} (${s.runtime}, id=${s.peerId}, state=${s.liveState})`),
            ]
          : [
              `Finish preview for "${plan.squad.name}" (${plan.squad.workspace}):`,
              `Work:    ${plan.workSummary}`,
              `Windows: ${plan.windowSummary}`,
              ...(plan.warnings.length ? ['Warnings:', ...plan.warnings.map((w) => `  ! ${w}`)] : []),
              ...(plan.seatsToStop.length
                ? ['Windows to close:', ...plan.seatsToStop.map((s) => `  - ${s.peerName} (${s.runtime}, id=${s.peerId})`)]
                : ['Windows to close: (none — all already closed)']),
            ];
        writeOut(io, jsonMode, plan, lines.join('\n'));
        return 0;
      }

      const parseItem = (raw) => {
        const trimmed = raw.trim();
        if (trimmed.startsWith('{')) {
          try {
            return JSON.parse(trimmed);
          } catch {
            // fall through
          }
        }
        const idMatch = /^(LE-\d+)\s*:\s*(.+)$/i.exec(trimmed);
        if (idMatch) {
          return { id: idMatch[1].toUpperCase(), text: idMatch[2].trim(), ...(flags.area ? { area: flags.area } : {}) };
        }
        return { text: trimmed, ...(flags.area ? { area: flags.area } : {}) };
      };
      const result = beginFinish({
        cwd,
        squadName,
        workOutcome: flags.outcome || 'unverified',
        summary: flags.summary || '',
        changes: flags.change || [],
        looseEnds: (flags.looseEnd || []).map(parseItem),
        approvedLessons: (flags.lesson || []).map(parseItem),
        acceptedUncertainty: flags.uncertainty || '',
        windowsInfo,
        callerId: flags.callerId,
      });
      const unresolvedNonStop = (result.unresolvedDispositions || []).filter(
        (d) => !(result.seatsToStop || []).some((s) => s.role === d.role)
      );
      const lines = result.alreadyFinished
        ? [`Squad "${result.squad.name}" is already finished (${result.closeout.closeoutId}).`]
        : [
            `${result.resumedRetry ? 'Resuming' : 'Sealed'} closeout ${result.closeout.closeoutId} for "${result.squad.name}" (status: ${result.squad.status}, work: ${result.closeout.workOutcome}).`,
            `File: ${result.closeout.filePath}`,
            ...(result.seatsToStop.length
              ? [
                  'Close each window by UUID then run "pi-squads finish-confirm":',
                  ...result.seatsToStop.map((s) => `- stop ${s.peerName} (${s.runtime}, id=${s.peerId})`),
                ]
              : []),
            ...(unresolvedNonStop.length
              ? [
                  'Still unresolved (not auto-closed):',
                  ...unresolvedNonStop.map((d) => `- ${d.role} (${d.disposition}): ${d.note || 'requires confirmation'}`),
                ]
              : []),
            ...(result.squad.status === 'finished' ? ['All windows verified resolved — squad archived as finished.'] : []),
          ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'finish-confirm') {
      const [squadName, ...pairArgs] = rest;
      if (!squadName || pairArgs.length === 0) {
        throw new Error('Usage: pi-squads finish-confirm <squad> (<role>=<closed|already_closed|accepted_open|failed|unknown> ...)');
      }
      const receipts = pairArgs.map((pair) => {
        const kv = splitKeyValue(pair);
        if (!kv || !kv[0] || !kv[1]) {
          throw new Error(`Invalid receipt "${pair}". Expected "<role>=<closed|already_closed|accepted_open|failed|unknown>".`);
        }
        return { role: kv[0], outcome: kv[1] };
      });
      const result = recordFinishReceipts({ cwd, squadName, receipts });
      const lines = [
        result.complete
          ? `Finished squad "${result.squad.name}" (${result.closeout.closeoutId}) — all planned windows verified resolved.`
          : `Closeout incomplete for "${result.squad.name}" — ${result.remainingStops.length} window(s) still unresolved:`,
        ...result.remainingStops.map((s) => `- remaining: ${s.peerName} (${s.runtime}, id=${s.peerId}, status=${s.disposition})`),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'receipts') {
      const [squadName, ...pairArgs] = rest;
      if (!squadName || !flags.op || pairArgs.length === 0) {
        throw new Error('Usage: pi-squads receipts <squad> --op <park|regroup|retire> (<role[@uuid[#opId]]>=<outcome> ...)');
      }
      const receipts = pairArgs.map((pair) => {
        const kv = splitKeyValue(pair);
        if (!kv || !kv[0] || !kv[1]) {
          throw new Error(`Invalid receipt "${pair}". Expected "<role[@uuid[#opId]]>=<outcome>".`);
        }
        const lhs = kv[0];
        const atIdx = lhs.indexOf('@');
        if (atIdx !== -1) {
          const role = lhs.slice(0, atIdx).trim();
          const restId = lhs.slice(atIdx + 1).trim();
          if (!role || !restId) {
            throw new Error(`Invalid receipt "${pair}". Both role and UUID are required in "<role>@<uuid>[#<opId>]=<outcome>".`);
          }
          const hashIdx = restId.indexOf('#');
          if (hashIdx !== -1) {
            const peerId = restId.slice(0, hashIdx).trim();
            const opId = restId.slice(hashIdx + 1).trim();
            if (!peerId || !opId) {
              throw new Error(`Invalid receipt "${pair}". Expected "<role>@<uuid>#<opId>=<outcome>".`);
            }
            return { role, peerId, opId, outcome: kv[1] };
          }
          return { role, peerId: restId, outcome: kv[1] };
        }
        if (flags.op === 'retire') {
          throw new Error(`Invalid retire receipt "${pair}". Bound retire receipts require "<role>@<uuid>#<opId>=<outcome>".`);
        }
        return { role: lhs, outcome: kv[1] };
      });
      const result = recordSeatReceipts({ cwd, squadName, operation: flags.op, receipts });
      const lines = [
        `Recorded ${result.updated.length} receipt(s) for "${result.squad.name}" (${result.operation}, squad status: ${result.squad.status}).`,
        ...result.remaining.map((s) => `- retry needed: ${s.peerName} (id=${s.peerId})`),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'memory') {
      const sub = (rest[0] || 'show').toLowerCase();
      if (sub === 'show' || sub === 'list') {
        const mem = queryProjectMemory({
          cwd,
          area: flags.area || '',
          maxLooseEndsShown: flags.all ? 200 : 5,
          maxLessonsShown: flags.all ? 100 : 3,
          includeClosed: Boolean(flags.all),
        });
        const lines = [
          `Project Memory — ${mem.displayName} (${mem.projectKey}${mem.reconnected ? ', reconnected' : ''})`,
          `Summary: ${mem.summary}`,
          ...(mem.knownAreas.length ? [`Known areas: ${mem.knownAreas.join(', ')}`] : []),
          '',
          `OPEN LOOSE ENDS (${mem.looseEnds.length}/${mem.totalOpenLooseEnds} shown):`,
          ...(mem.looseEnds.length
            ? mem.looseEnds.map(
                (l) =>
                  `- ${l.id} [${l.area}] (owner: ${l.owner}, since ${l.createdAt.slice(0, 10)}): ${l.text}${l.fromOtherCheckout ? ' [other checkout]' : ''}`
              )
            : ['  (none)']),
          ...(mem.hiddenMatchingLooseEndsCount > 0 ? [`  ... +${mem.hiddenMatchingLooseEndsCount} more (pass --all to view)`] : []),
          '',
          `APPROVED LESSONS (${mem.lessons.length}/${mem.totalActiveLessons} shown):`,
          ...(mem.lessons.length
            ? mem.lessons.map((l) => `- ${l.id} [${l.area}]: ${l.text}${l.when ? ` (when: ${l.when})` : ''}`)
            : ['  (none)']),
        ];
        writeOut(io, jsonMode, mem, lines.join('\n'));
        return 0;
      }
      if (sub === 'loose-end') {
        const text = rest.slice(1).join(' ').trim() || flags.text;
        if (!text) throw new Error('Usage: pi-squads memory loose-end <text> [--area <slug>] [--owner <name>] [--done-when <text>]');
        const res = recordLooseEnds({
          cwd,
          items: [{ text, area: flags.area || 'general', owner: flags.owner || 'unassigned', clearingCondition: flags.doneWhen || '', linkedFromId: flags.link }],
          source: { type: 'direct', request: text },
        });
        const item = res.recorded[0] || res.updated[0];
        writeOut(io, jsonMode, res, item ? `Recorded loose end ${item.id} [${item.area}]: ${item.text}` : 'No changes.');
        return 0;
      }
      if (sub === 'resolve') {
        const id = rest[1];
        if (!id) throw new Error('Usage: pi-squads memory resolve <LE-ID> [--status done|dropped] [--note <text>]');
        const res = resolveLooseEnd({ cwd, id, status: flags.status || 'done', note: flags.note || '' });
        writeOut(io, jsonMode, res, `Marked ${res.looseEnd.id} as ${res.looseEnd.status}.`);
        return 0;
      }
      if (sub === 'lesson') {
        const text = rest.slice(1).join(' ').trim() || flags.text;
        if (!text) throw new Error('Usage: pi-squads memory lesson <text> [--when <text>] [--area <slug>]');
        const res = recordLessons({
          cwd,
          items: [{ text, when: flags.when || '', area: flags.area || 'general' }],
          source: { type: 'direct', request: text },
        });
        const item = res.recorded[0] || res.skippedExisting[0];
        writeOut(io, jsonMode, res, item ? `Saved approved lesson ${item.id} [${item.area}]: ${item.text}` : 'No changes.');
        return 0;
      }
      if (sub === 'retire-lesson') {
        const id = rest[1];
        if (!id) throw new Error('Usage: pi-squads memory retire-lesson <LS-ID> [--reason <text>]');
        const res = retireLesson({ cwd, id, reason: flags.reason || '' });
        writeOut(io, jsonMode, res, `Retired lesson ${res.lesson.id}.`);
        return 0;
      }
      if (sub === 'replace-lesson') {
        const id = rest[1];
        const newText = rest.slice(2).join(' ').trim() || flags.text;
        if (!id || !newText) throw new Error('Usage: pi-squads memory replace-lesson <LS-ID> <new-text> [--when <text>] [--area <slug>]');
        const res = replaceLesson({ cwd, id, text: newText, when: flags.when || '', area: flags.area, source: { type: 'direct', request: newText } });
        writeOut(io, jsonMode, res, `Replaced ${res.replaced.id} with ${res.lesson.id}: ${res.lesson.text}`);
        return 0;
      }
      if (sub === 'projects') {
        const projects = listProjectMemories();
        const lines = projects.map(
          (p) => `- ${p.projectKey} (${p.displayName}, ${p.anchorKind}) · ${p.openLooseEnds} open loose end(s) · ${p.activeLessons} lesson(s)`
        );
        writeOut(io, jsonMode, { projects }, lines.join('\n') || '(no saved project memories yet)');
        return 0;
      }
      if (sub === 'reconnect') {
        const targetKey = rest[1];
        if (!targetKey) throw new Error('Usage: pi-squads memory reconnect <project-key> [--cwd <dir>]');
        const res = reconnectProjectMemory({ cwd, targetProjectKey: targetKey });
        writeOut(io, jsonMode, res, `Reconnected ${res.checkout} to project memory "${res.projectKey}". ${res.note}`);
        return 0;
      }
      throw new Error(`Unknown memory action "${sub}". Run "pi-squads --help" for memory commands.`);
    }

    if (cmd === 'park') {
      const [squadName] = rest;
      if (!squadName) throw new Error('Usage: pi-squads park <squad> [--note <text>] [--plan] [--no-live]');
      const windowsInfo = flags.noLive ? null : queryCommsWindows(process.env, { callerId: flags.callerId });
      const result = parkSquad({
        cwd,
        squadName,
        note: flags.note || '',
        planOnly: true,
        windowsInfo,
        callerId: flags.callerId,
      });
      const header = result.alreadyParked
        ? `Squad "${result.squad.name}" is already parked (0 windows left to stop).`
        : result.seatsToStop.length > 0
          ? `Park plan for "${result.squad.name}" (${result.seatsToStop.length} window(s) to stop — confirm with "pi-squads receipts ${result.squad.name} --op park <role>=closed ..."):`
          : `Squad "${result.squad.name}" has no open windows to stop (status: ${result.squad.status}).`;
      const lines = [
        header,
        ...result.seatsToStop.map((s) => `- stop ${s.peerName} (${s.runtime}, id=${s.peerId})`),
        ...(result.skippedSharedSeats || []).map((s) => `- skipped shared seat ${s.role} (id=${s.peerId})`),
      ];
      writeOut(io, jsonMode, result, lines.join('\n'));
      return 0;
    }

    if (cmd === 'regroup') {
      const [squadName] = rest;
      if (!squadName) throw new Error('Usage: pi-squads regroup <squad> [--focus <text>] [--plan] [--no-live]');
      const windowsInfo = flags.noLive ? null : queryCommsWindows(process.env, { callerId: flags.callerId });
      const result = regroupSquad({
        cwd,
        squadName,
        focus: flags.focus || '',
        planOnly: true,
        windowsInfo,
        callerId: flags.callerId,
      });
      const lines = [
        `Regroup plan for "${result.squad.name}" (${result.seatsToWake.length} seat(s) to wake, ${result.alreadyOnlineSeats?.length || 0} already online, ${result.pendingSeats.length} pending):`,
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
      if (!squadName || !flags.role) throw new Error('Usage: pi-squads retire <squad> --role <role> [--reason <text>] [--closed]');
      const windowsInfo = flags.noLive ? null : queryCommsWindows(process.env, { callerId: flags.callerId });
      const result = retireSeat({
        cwd,
        squadName,
        role: flags.role,
        reason: flags.reason || '',
        closed: Boolean(flags.closed),
        windowsInfo,
        callerId: flags.callerId,
      });
      writeOut(
        io,
        jsonMode,
        result,
        result.alreadyRetired
          ? `Seat "${result.seat.role}" is already ${result.seat.state}.${result.stopTarget ? ` (Stop id=${result.stopTarget.peerId} then run "pi-squads receipts ${result.squad.name} --op retire ${result.seat.role}@${result.stopTarget.peerId}${result.stopTarget.retireOpId ? `#${result.stopTarget.retireOpId}` : ''}=closed".)` : ''}`
          : result.pendingStop
            ? `Retiring seat "${result.seat.role}" (${result.seat.peerName}) — stop id=${result.stopTarget.peerId} then run "pi-squads receipts ${result.squad.name} --op retire ${result.seat.role}@${result.stopTarget.peerId}${result.stopTarget.retireOpId ? `#${result.stopTarget.retireOpId}` : ''}=closed"`
            : `Retired seat "${result.seat.role}" (${result.seat.peerName})`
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
