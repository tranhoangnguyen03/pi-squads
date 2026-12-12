import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { runCli } from '../src/cli.mjs';
import { listExperts, parseFrontmatter, resolveExpert } from '../src/experts.mjs';
import { listFormations, resolveFormation } from '../src/formations.mjs';
import { canonicalizeWorkspace, getWorkspaceDir } from '../src/paths.mjs';

const execFileAsync = promisify(execFile);
const BIN_PATH = path.resolve('bin/pi-squads.mjs');

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-squads-test-'));
  const home = path.join(root, 'squads-home');
  const wsA = path.join(root, 'work-repo-a');
  const wsB = path.join(root, 'work-sharepoint-b');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });
  return { root, home, wsA, wsB };
}

async function execCli(argv, home) {
  const prev = process.env.PI_SQUADS_HOME;
  process.env.PI_SQUADS_HOME = home;
  let stdout = '';
  let stderr = '';
  try {
    const code = await runCli(argv, {
      stdout: (s) => { stdout += s; },
      stderr: (s) => { stderr += s; },
    });
    return { code, stdout, stderr };
  } finally {
    if (prev === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prev;
  }
}

test('parseFrontmatter extracts scalars, lists, and body cleanly', () => {
  const parsed = parseFrontmatter(`---
id: custom-qa
title: "QA Specialist"
runtime: pi
refs:
  - docs/testing.md
  - README.md
---
Own release verification.
`);
  assert.equal(parsed.data.id, 'custom-qa');
  assert.equal(parsed.data.title, 'QA Specialist');
  assert.equal(parsed.data.runtime, 'pi');
  assert.deepEqual(parsed.data.refs, ['docs/testing.md', 'README.md']);
  assert.equal(parsed.body, 'Own release verification.');
});

test('workspace override with custom filename beats bundled expert and formation IDs', () => {
  const { root, home, wsA } = makeTempEnv();
  const prev = process.env.PI_SQUADS_HOME;
  process.env.PI_SQUADS_HOME = home;
  try {
    // Workspace override stored under a DIFFERENT filename still beats bundled backend-engineer.md
    const wsExperts = path.join(getWorkspaceDir(wsA), 'experts');
    fs.mkdirSync(wsExperts, { recursive: true });
    fs.writeFileSync(
      path.join(wsExperts, 'custom-backend-file.md'),
      '---\nid: backend-engineer\ntitle: Custom Repo Backend\nruntime: agy\n---\nCustom contract.\n',
      'utf8'
    );
    const resolvedExpert = resolveExpert(wsA, 'backend-engineer');
    assert.equal(resolvedExpert.source, 'workspace');
    assert.equal(resolvedExpert.title, 'Custom Repo Backend');
    assert.equal(resolvedExpert.runtime, 'agy');
    assert.equal(listExperts(wsA).find((e) => e.id === 'backend-engineer').source, 'workspace');

    // Workspace formation override stored under a DIFFERENT filename beats bundled backend-ship.json
    const wsFormations = path.join(getWorkspaceDir(wsA), 'formations');
    fs.mkdirSync(wsFormations, { recursive: true });
    fs.writeFileSync(
      path.join(wsFormations, 'my-custom-formation.json'),
      JSON.stringify({ name: 'backend-ship', description: 'Custom override', seats: [{ role: 'lead', expert: 'backend-engineer' }] }),
      'utf8'
    );
    const resolvedForm = resolveFormation(wsA, 'backend-ship');
    assert.equal(resolvedForm.source, 'workspace');
    assert.equal(resolvedForm.seats[0].role, 'lead');
    assert.equal(listFormations(wsA).find((f) => f.name === 'backend-ship').source, 'workspace');
  } finally {
    if (prev === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('full lifecycle, batch bind, interrupted-stop retry, status consistency, and dry-run/re-prepare', async () => {
  const { root, home, wsA, wsB } = makeTempEnv();
  try {
    // 1. Dry-run previews without writing files
    const dry = await execCli(
      ['prepare', 'checkout', '--formation=product-design', '--dry-run', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(dry.code, 0, dry.stdout);
    const dryData = JSON.parse(dry.stdout);
    assert.equal(dryData.dryRun, true);
    assert.equal(fs.existsSync(dryData.squad.squadDir), false);

    // 2. Prepare then re-prepare while all seats are still pending (recovers from wrong runtime!)
    const prep1 = await execCli(
      ['prepare', 'checkout', 'backend-engineer', 'product-designer', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(prep1.code, 0);
    const prep2 = await execCli(
      ['prepare', 'checkout', 'backend-engineer', 'product-designer', '--runtime=pi', '--goal=Redesign checkout', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(prep2.code, 0, prep2.stdout);
    const prepData = JSON.parse(prep2.stdout);
    assert.equal(prepData.squad.workspace, canonicalizeWorkspace(wsA));
    assert.equal(prepData.spawnSpecs.every((s) => s.runtime === 'pi'), true);
    assert.deepEqual(fs.readdirSync(wsA), []);

    // 3. Squad names "experts" and "formations" do not collide with override dirs
    assert.equal((await execCli(['prepare', 'experts', 'backend-engineer', `--cwd=${wsB}`, '--json'], home)).code, 0);
    assert.equal((await execCli(['prepare', 'formations', 'backend-engineer', `--cwd=${wsB}`, '--json'], home)).code, 0);

    // 4. Reject non-UUID peer IDs and duplicate peer IDs; accept batch bind
    const peer1 = '11111111-1111-4111-8111-111111111111';
    const peer2 = '22222222-2222-4222-8222-222222222222';
    const badUuid = await execCli(['bind', 'checkout', 'backend=not-a-uuid', `--cwd=${wsA}`, '--json'], home);
    assert.equal(badUuid.code, 1);
    assert.match(JSON.parse(badUuid.stdout).error.message, /exact pi-comms peer UUID/);

    const batchBind = await execCli(
      ['bind', 'checkout', `backend=${peer1}`, `product-designer=${peer2}`, `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(batchBind.code, 0, batchBind.stdout);
    assert.equal(JSON.parse(batchBind.stdout).boundSeats.length, 2);

    // Status exposes recoverable kickoffText per seat
    const st = JSON.parse((await execCli(['status', 'checkout', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.ok(st.squad.seats[0].kickoffText.includes(prepData.squad.charter));

    // 5. Park transitions seats to parked AND retry still returns bound seatsToStop for interrupted-stop recovery
    const park1 = JSON.parse((await execCli(['park', 'checkout', '--note=API audit done', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(park1.squad.status, 'parked');
    assert.equal(park1.alreadyParked, false);
    assert.deepEqual(park1.seatsToStop.map((s) => s.peerId), [peer1, peer2]);

    const park2 = JSON.parse((await execCli(['park', 'checkout', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(park2.alreadyParked, true);
    assert.deepEqual(park2.seatsToStop.map((s) => s.peerId), [peer1, peer2]);

    // 6. Regroup wakes parked seats
    const reg = JSON.parse((await execCli(['regroup', 'checkout', '--focus=Promo API', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(reg.squad.status, 'active');
    assert.equal(reg.seatsToWake.length, 2);

    // 7. Add pending seat + retire active seats -> aggregate status stays consistent ("preparing", not "active" or "retired")
    const added = JSON.parse((await execCli(['add', 'checkout', 'ops:devops-engineer', '--runtime=pi', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(added.seat.role, 'ops');

    const ret1 = JSON.parse((await execCli(['retire', 'checkout', '--role=backend', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret1.stopTarget.peerId, peer1);
    const ret2 = JSON.parse((await execCli(['retire', 'checkout', '--role=product-designer', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret2.squad.status, 'preparing'); // only pending seat "ops" remains!
    // Retrying retire still returns stopTarget for interrupted-stop recovery
    const ret2Retry = JSON.parse((await execCli(['retire', 'checkout', '--role=product-designer', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret2Retry.alreadyRetired, true);
    assert.equal(ret2Retry.stopTarget.peerId, peer2);

    // Retire last pending seat -> squad becomes "retired"; adding a new seat flips it back to "preparing"
    const ret3 = JSON.parse((await execCli(['retire', 'checkout', '--role=ops', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret3.squad.status, 'retired');
    const added2 = JSON.parse((await execCli(['add', 'checkout', 'qa:security-reviewer', '--runtime=pi', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(added2.squad.status, 'preparing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('concurrent subprocess binds serialize cleanly via squad lock without losing updates', async () => {
  const { root, home, wsA } = makeTempEnv();
  try {
    const env = { ...process.env, PI_SQUADS_HOME: home };
    await execFileAsync(process.execPath, [BIN_PATH, 'prepare', 'race', 'backend-engineer', 'devops-engineer', `--cwd=${wsA}`, '--json'], { env });

    const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const p2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    await Promise.all([
      execFileAsync(process.execPath, [BIN_PATH, 'bind', 'race', `backend=${p1}`, `--cwd=${wsA}`, '--json'], { env }),
      execFileAsync(process.execPath, [BIN_PATH, 'bind', 'race', `devops=${p2}`, `--cwd=${wsA}`, '--json'], { env }),
    ]);

    const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, 'status', 'race', `--cwd=${wsA}`, '--json'], { env });
    const status = JSON.parse(stdout);
    assert.equal(status.squad.seats.find((s) => s.role === 'backend').peerId, p1);
    assert.equal(status.squad.seats.find((s) => s.role === 'devops').peerId, p2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rejects reserved Windows device names and drains >64KiB piped JSON without truncation', async () => {
  const { root, home, wsA } = makeTempEnv();
  try {
    const winBad = await execCli(['prepare', 'con', 'backend-engineer', `--cwd=${wsA}`, '--json'], home);
    assert.equal(winBad.code, 1);
    assert.match(JSON.parse(winBad.stdout).error.message, /Reserved Windows device/);

    // Seed enough global experts to exceed 65,536 bytes of JSON output through a pipe
    const globalExperts = path.join(home, 'experts');
    fs.mkdirSync(globalExperts, { recursive: true });
    for (let i = 0; i < 300; i += 1) {
      fs.writeFileSync(
        path.join(globalExperts, `expert-${i}.md`),
        `---\nid: expert-${i}\ntitle: Expert ${i}\nsummary: ${'x'.repeat(180)}\nruntime: pi\n---\nContract ${i}.\n`,
        'utf8'
      );
    }
    const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, 'experts', '--json'], {
      env: { ...process.env, PI_SQUADS_HOME: home },
      maxBuffer: 4 * 1024 * 1024,
    });
    assert.ok(stdout.length > 65536, `Expected >64KiB piped JSON, got ${stdout.length}`);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.ok(parsed.experts.length >= 300);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('install-agy refuses unrelated non-empty dirs and overlapping targets, and supports reinstall', async () => {
  const { root, home } = makeTempEnv();
  try {
    // 1. Refuse to overwrite unrelated non-empty directory (e.g., parent plugins dir containing pi-comms)
    const unrelatedDir = path.join(root, 'plugins-parent');
    fs.mkdirSync(unrelatedDir, { recursive: true });
    fs.writeFileSync(path.join(unrelatedDir, 'keep-me.txt'), 'safe', 'utf8');
    const refused = await execCli(['install-agy', `--target=${unrelatedDir}`, '--json'], home);
    assert.equal(refused.code, 1);
    assert.match(JSON.parse(refused.stdout).error.message, /Refusing to overwrite non-empty directory/);
    assert.equal(fs.readFileSync(path.join(unrelatedDir, 'keep-me.txt'), 'utf8'), 'safe');

    // 2. Clean install succeeds and standalone CLI runs
    const pluginDest = path.join(unrelatedDir, 'pi-squads');
    const first = await execCli(['install-agy', `--target=${pluginDest}`, '--json'], home);
    assert.equal(first.code, 0, first.stdout);
    const cliPath = JSON.parse(first.stdout).cliPath;

    // 3. Reinstall into existing owned pi-squads plugin succeeds
    const second = await execCli(['install-agy', `--target=${pluginDest}`, '--json'], home);
    assert.equal(second.code, 0, second.stdout);

    // 4. Running installed CLI against its own target refuses self-deletion!
    const selfRes = execFileSync(process.execPath, [cliPath, 'install-agy', `--target=${pluginDest}`, '--json'], {
      env: { ...process.env, PI_SQUADS_HOME: home },
      encoding: 'utf8',
    }).toString();
    // Should exit non-zero — handled below via try/catch
    assert.fail(`Expected self-overlap install to fail, got: ${selfRes}`);
  } catch (err) {
    if (err.code === 'ERR_ASSERTION') throw err;
    const parsed = JSON.parse(err.stdout.toString());
    assert.equal(parsed.ok, false);
    assert.match(parsed.error.message, /overlaps the running pi-squads source/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Round 2 regressions: re-prepare preserves data, retired UUID reuse never stops active seat, ..copy overlap blocked, batch dup role rejected', async () => {
  const { root, home, wsA } = makeTempEnv();
  try {
    // 1. Re-prepare preserves artifacts, log.md history, and CHARTER.md edits
    const p1 = JSON.parse((await execCli(['prepare', 'keep', 'backend-engineer', `--cwd=${wsA}`, '--json'], home)).stdout);
    fs.writeFileSync(path.join(p1.squad.artifactsDir, 'spec.md'), 'important spec', 'utf8');
    fs.appendFileSync(p1.squad.charter, '\nCustom charter note\n', 'utf8');
    await execCli(['log', 'keep', '--who=Main', '--text=Early note before re-prepare', `--cwd=${wsA}`, '--json'], home);

    const p2 = JSON.parse((await execCli(['prepare', 'keep', 'backend-engineer', 'devops-engineer', '--runtime=pi', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(p2.ok, true);
    assert.equal(fs.readFileSync(path.join(p2.squad.artifactsDir, 'spec.md'), 'utf8'), 'important spec');
    assert.ok(fs.readFileSync(p2.squad.log, 'utf8').includes('Early note before re-prepare'));
    assert.ok(fs.readFileSync(p2.squad.charter, 'utf8').includes('Custom charter note'));

    // 2. Duplicate role in batch bind is rejected; duplicate peerId across active seats is rejected
    const u1 = '11111111-1111-4111-8111-111111111111';
    const u2 = '22222222-2222-4222-8222-222222222222';
    const dupRole = await execCli(['bind', 'keep', `backend=${u1}`, `backend=${u2}`, `--cwd=${wsA}`, '--json'], home);
    assert.equal(dupRole.code, 1);
    assert.match(JSON.parse(dupRole.stdout).error.message, /Duplicate role "backend"/);

    const dupPeer = await execCli(['bind', 'keep', `backend=${u1}`, `devops=${u1}`, `--cwd=${wsA}`, '--json'], home);
    assert.equal(dupPeer.code, 1);
    assert.match(JSON.parse(dupPeer.stdout).error.message, /already bound/);

    // 3. Retired UUID reused by active seat B must NOT be returned as stopTarget when retrying retire on A
    assert.equal((await execCli(['bind', 'keep', `backend=${u1}`, `--cwd=${wsA}`, '--json'], home)).code, 0);
    assert.equal((await execCli(['retire', 'keep', '--role=backend', `--cwd=${wsA}`, '--json'], home)).code, 0);
    assert.equal((await execCli(['bind', 'keep', `devops=${u1}`, `--cwd=${wsA}`, '--json'], home)).code, 0);
    const retryRetireA = JSON.parse((await execCli(['retire', 'keep', '--role=backend', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(retryRetireA.alreadyRetired, true);
    assert.equal(retryRetireA.stopTarget, null);

    // 4. pendingSeats on regroup includes kickoffText
    await execCli(['add', 'keep', 'frontend-engineer', '--runtime=pi', `--cwd=${wsA}`, '--json'], home);
    const reg = JSON.parse((await execCli(['regroup', 'keep', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(reg.pendingSeats.length, 1);
    assert.ok(reg.pendingSeats[0].kickoffText.includes(p2.squad.charter));

    // 5. Overlap detection catches "..copy" child dir inside running source
    const childDotDot = await execCli(['install-agy', `--target=${path.join(path.resolve('.'), '..copy')}`, '--json'], home);
    assert.equal(childDotDot.code, 1);
    assert.match(JSON.parse(childDotDot.stdout).error.message, /overlaps the running pi-squads source/);

    // 6. Unrelated invalid file in global dir does not block valid workspace override
    const globalExperts = path.join(home, 'experts');
    fs.mkdirSync(globalExperts, { recursive: true });
    fs.writeFileSync(path.join(globalExperts, 'broken.md'), '---\nid: broken\nruntime: invalid-rt\n---\nBad.\n', 'utf8');
    const resolved = resolveExpert(wsA, 'backend-engineer');
    assert.equal(resolved.id, 'backend-engineer');

    // 7. Cross-squad retired UUID reuse never returns active peer in Squad B as stopTarget in Squad A
    const uCross = '99999999-9999-4999-8999-999999999999';
    await execCli(['prepare', 'squad-a', 'backend-engineer', `--cwd=${wsA}`, '--json'], home);
    await execCli(['prepare', 'squad-b', 'backend-engineer', `--cwd=${wsA}`, '--json'], home);
    await execCli(['bind', 'squad-a', `backend=${uCross}`, `--cwd=${wsA}`, '--json'], home);
    await execCli(['retire', 'squad-a', '--role=backend', `--cwd=${wsA}`, '--json'], home);
    await execCli(['bind', 'squad-b', `backend=${uCross}`, `--cwd=${wsA}`, '--json'], home);
    const crossRetry = JSON.parse((await execCli(['retire', 'squad-a', '--role=backend', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(crossRetry.alreadyRetired, true);
    assert.equal(crossRetry.stopTarget, null);

    // 8. Competing stale-lock reclaimers advance monotonic epochs without unlinking a live lock
    const env = { ...process.env, PI_SQUADS_HOME: home };
    const stalePrep = JSON.parse(
      (await execFileAsync(process.execPath, [BIN_PATH, 'prepare', 'stale-race', 'backend-engineer', 'devops-engineer', `--cwd=${wsA}`, '--json'], { env })).stdout
    );
    const lockDir = path.join(path.dirname(stalePrep.squad.squadDir), '.locks', 'stale-race');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(
      path.join(lockDir, 'lock.50'),
      JSON.stringify({ state: 'held', epoch: 50, pid: 999999, token: 'dead-token' }) + '\n',
      'utf8'
    );
    const s1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const s2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    await Promise.all([
      execFileAsync(process.execPath, [BIN_PATH, 'bind', 'stale-race', `backend=${s1}`, `--cwd=${wsA}`, '--json'], { env }),
      execFileAsync(process.execPath, [BIN_PATH, 'bind', 'stale-race', `devops=${s2}`, `--cwd=${wsA}`, '--json'], { env }),
    ]);
    const staleStatus = JSON.parse(
      (await execFileAsync(process.execPath, [BIN_PATH, 'status', 'stale-race', `--cwd=${wsA}`, '--json'], { env })).stdout
    );
    assert.equal(staleStatus.squad.seats.find((s) => s.role === 'backend').peerId, s1);
    assert.equal(staleStatus.squad.seats.find((s) => s.role === 'devops').peerId, s2);
    assert.equal(fs.existsSync(path.join(lockDir, 'lock.50')), false);

    // 9. An aged lock held by a LIVE pid is never evicted or advanced past
    const liveEpochPath = path.join(lockDir, 'lock.99');
    const past = new Date(Date.now() - 20_000);
    fs.writeFileSync(
      liveEpochPath,
      JSON.stringify({ state: 'held', epoch: 99, pid: process.pid, token: 'live-epoch-token' }) + '\n',
      'utf8'
    );
    fs.utimesSync(liveEpochPath, past, past);
    const blocked = await execFileAsync(
      process.execPath,
      [BIN_PATH, 'log', 'stale-race', '--who=Main', '--text=should-wait', `--cwd=${wsA}`, '--json'],
      { env }
    ).catch((err) => err);
    assert.ok(blocked.code === 1, 'contender must not advance past a live-PID lock epoch');
    assert.equal(JSON.parse(fs.readFileSync(liveEpochPath, 'utf8')).token, 'live-epoch-token');
    fs.rmSync(liveEpochPath, { force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Phase 3: Captain 4-tab Admin View, Guide, custom experts, window enrichment, and Pi /squads extension', async () => {
  const { root, home, wsA } = makeTempEnv();
  const prevCommsBin = process.env.PI_COMMS_BIN;
  const prevSquadsHome = process.env.PI_SQUADS_HOME;
  try {
    const uBackend = '11111111-1111-4111-8111-111111111111';
    const uDesigner = '22222222-2222-4222-8222-222222222222';
    const uSolo = '33333333-3333-4333-8333-333333333333';
    const uSoloDup = '44444444-4444-4444-8444-444444444444';

    await execCli(
      ['prepare', 'checkout', 'backend:backend-engineer', 'designer:product-designer', '--goal=Redesign checkout flow', `--cwd=${wsA}`, '--json'],
      home
    );
    const bindRes = await execCli(
      ['bind', 'checkout', `backend=${uBackend}`, `designer=${uDesigner}`, `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(bindRes.code, 0, bindRes.stdout || bindRes.stderr);

    // Fake pi-comms CLI to test live window enrichment, duplicate-name UUID disambiguation, and wake/stop actions
    const fakeComms = path.join(root, 'fake-pi-comms.mjs');
    const callsLog = path.join(root, 'comms-calls.jsonl');
    fs.writeFileSync(
      fakeComms,
      `import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(args) + '\\n');
if (process.env.FAKE_COMMS_FAIL === '1') {
  console.log(JSON.stringify({ ok: false, error: { code: 'BROKER_DOWN', message: 'BROKER_DOWN: simulated error' } }));
  process.exit(1);
}
if (args[0] === 'windows' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    action: 'listed',
    brokerOnline: true,
    peers: [
      { id: ${JSON.stringify(uBackend)}, name: 'checkout.backend', runtime: 'pi', cwd: ${JSON.stringify(wsA)}, status: 'online', managed: true },
      { id: ${JSON.stringify(uDesigner)}, name: 'checkout.designer', runtime: 'agy', cwd: ${JSON.stringify(wsA)}, status: 'offline', managed: false },
      { id: ${JSON.stringify(uSolo)}, name: 'quick-helper', runtime: 'pi', cwd: ${JSON.stringify(wsA)}, status: 'online', managed: true },
      { id: ${JSON.stringify(uSoloDup)}, name: 'quick-helper', runtime: 'pi', cwd: ${JSON.stringify(wsA)}, status: 'online', managed: true }
    ]
  }));
} else if (args[0] === 'windows' && (args[1] === 'wake' || args[1] === 'stop')) {
  console.log(JSON.stringify({ ok: true, action: args[1] === 'wake' ? 'woken' : 'stopped' }));
} else {
  process.exit(1);
}
`,
      'utf8'
    );

    process.env.PI_COMMS_BIN = fakeComms;
    process.env.PI_SQUADS_HOME = home;

    // 1. All 4 Captain's View cards render cleanly
    const allView = await execCli(['admin', 'all', `--cwd=${wsA}`], home);
    assert.equal(allView.code, 0);
    assert.match(allView.stdout, /CAPTAIN'S VIEW/);
    assert.match(allView.stdout, /checkout/);
    assert.match(allView.stdout, /Redesign checkout flow/);
    assert.match(allView.stdout, /AVAILABLE EXPERTS/);
    assert.match(allView.stdout, /READY-MADE TEAM PRESETS/);
    assert.match(allView.stdout, /Squad: checkout/);
    assert.match(allView.stdout, /Solo teammate/);
    assert.match(allView.stdout, /KEY TERMS \(plain English\)/);
    assert.match(allView.stdout, /TRY YOUR FIRST TEAM IN 3 STEPS/);

    // 2. JSON snapshot includes live reconciled seats & enriched windows
    const snapRes = await execCli(['admin', 'squads', `--cwd=${wsA}`, '--json'], home);
    assert.equal(snapRes.code, 0);
    const snap = JSON.parse(snapRes.stdout);
    assert.equal(snap.ok, true);
    const checkout = snap.squads.find((s) => s.name === 'checkout');
    assert.equal(checkout.goal, 'Redesign checkout flow');
    assert.equal(checkout.seats.find((s) => s.role === 'backend').liveStatus, 'online');
    assert.equal(checkout.seats.find((s) => s.role === 'designer').liveStatus, 'offline');
    assert.equal(snap.windows.items.find((w) => w.id === uBackend).squad, 'checkout');
    assert.equal(snap.windows.items.find((w) => w.id === uSolo).squad, null);

    // 3. Guide command & custom expert creation / inspection
    const guideRes = await execCli(['guide', `--cwd=${wsA}`], home);
    assert.equal(guideRes.code, 0);
    assert.match(guideRes.stdout, /Shared Goal/);

    const createdExp = await execCli(
      ['create-expert', 'data-analyst', '--title=Data Analyst', '--runtime=pi', '--summary=SQL and metrics', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(createdExp.code, 0);
    assert.equal(JSON.parse(createdExp.stdout).expert.id, 'data-analyst');

    const dupExp = await execCli(['create-expert', 'data-analyst', `--cwd=${wsA}`, '--json'], home);
    assert.equal(dupExp.code, 1);
    assert.match(dupExp.stdout, /already exists/);

    const readExp = await execCli(['expert', 'data-analyst', `--cwd=${wsA}`], home);
    assert.equal(readExp.code, 0);
    assert.match(readExp.stdout, /Data Analyst \(data-analyst\) \[Pi\]/);

    // 4. install-agy bundles the /pi-squads:squads Captain's View skill too
    const pluginDest = path.join(root, 'agy-plugin');
    const inst = await execCli(['install-agy', `--target=${pluginDest}`, '--json'], home);
    assert.equal(inst.code, 0);
    assert.equal(fs.existsSync(path.join(pluginDest, 'skills', 'squads', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(pluginDest, 'skills', 'pi-squads', 'SKILL.md')), true);
    const agySkill = fs.readFileSync(path.join(pluginDest, 'skills', 'pi-squads', 'SKILL.md'), 'utf8');
    assert.match(agySkill, /comms_windows/);
    assert.match(agySkill, /structuredContent\.data\.peer\.id/);

    // 5. Pi /squads extension registers completions, opens tabs, and runs window close/wake
    const { default: piSquadsExt } = await import('../extensions/pi-squads.mjs');
    const commands = new Map();
    piSquadsExt({ registerCommand: (name, def) => commands.set(name, def) });
    const squadsCmd = commands.get('squads');
    assert.ok(squadsCmd, '/squads command must be registered');
    const comp = squadsCmd.getArgumentCompletions('w');
    assert.ok(Array.isArray(comp) && comp.some((c) => c.value === 'windows'));

    const notices = [];
    await squadsCmd.handler('guide', {
      cwd: wsA,
      hasUI: true,
      ui: { notify: (msg) => notices.push(msg), select: async () => null, input: async () => null },
    });
    assert.match(notices.at(-1), /KEY TERMS \(plain English\)/);

    // Interactive /squads windows -> pick SECOND duplicate-named quick-helper -> closes exact uSoloDup
    let selectStep = 0;
    await squadsCmd.handler('windows', {
      cwd: wsA,
      hasUI: true,
      ui: {
        notify: (msg) => notices.push(msg),
        select: async (_title, items) => {
          selectStep += 1;
          if (selectStep === 1) return items.find((i) => i.includes(uSoloDup));
          return 'Close window';
        },
        input: async () => null,
      },
    });
    assert.match(notices.at(-1), /Closed quick-helper/);

    // Interactive /squads windows -> pick saved-offline designer -> Wake window
    selectStep = 0;
    await squadsCmd.handler('windows', {
      cwd: wsA,
      hasUI: true,
      ui: {
        notify: (msg) => notices.push(msg),
        select: async (_title, items) => {
          selectStep += 1;
          if (selectStep === 1) return items.find((i) => i.includes(uDesigner));
          return 'Wake window';
        },
        input: async () => null,
      },
    });
    assert.match(notices.at(-1), /Woke checkout\.designer/);

    const loggedCalls = fs.readFileSync(callsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(loggedCalls.some((c) => c[0] === 'windows' && c[1] === 'stop' && c.includes(`--target=${uSoloDup}`)));
    assert.ok(!loggedCalls.some((c) => c[0] === 'windows' && c[1] === 'stop' && c.includes(`--target=${uSolo}`)));
    assert.ok(loggedCalls.some((c) => c[0] === 'windows' && c[1] === 'wake' && c.includes(`--target=${uDesigner}`)));

    // Esc (undefined) on summary prompt cancels custom expert creation cleanly
    let inputStep = 0;
    await squadsCmd.handler('experts', {
      cwd: wsA,
      hasUI: true,
      ui: {
        notify: (msg) => notices.push(msg),
        select: async (_title, items) => (items.includes('Pi') ? 'Pi' : '+ Create a new custom expert'),
        input: async () => {
          inputStep += 1;
          if (inputStep === 1) return 'cancelled-expert';
          if (inputStep === 2) return 'Cancelled Expert';
          return undefined;
        },
      },
    });
    assert.equal(fs.existsSync(path.join(home, 'experts', 'cancelled-expert.md')), false);

    // Embedded quotes/backslashes round-trip cleanly & missing-value/scoped-runtime flags fail
    const quotedExp = await execCli(
      ['create-expert', 'quote-expert', '--title=Quote "Pro" \\ Expert', '--summary=Handles "quotes" & \\paths', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(quotedExp.code, 0);
    const parsedQuoted = JSON.parse(quotedExp.stdout).expert;
    assert.equal(parsedQuoted.title, 'Quote "Pro" \\ Expert');
    assert.equal(parsedQuoted.summary, 'Handles "quotes" & \\paths');

    const badFlag = await execCli(['create-expert', 'bad-flag', '--title', '--workspace', `--cwd=${wsA}`, '--json'], home);
    assert.equal(badFlag.code, 1);
    assert.match(badFlag.stdout, /Missing value for --title/);

    const scopedRt = await execCli(['create-expert', 'bad-rt', '--runtime=role=agy', `--cwd=${wsA}`, '--json'], home);
    assert.equal(scopedRt.code, 1);
    assert.match(JSON.parse(scopedRt.stdout).error.message, /without "role="/);

    // Failed pi-comms list surfaces error & marks bound seats unknown instead of offline
    process.env.FAKE_COMMS_FAIL = '1';
    try {
      const failSnapRes = await execCli(['admin', 'all', `--cwd=${wsA}`, '--json'], home);
      assert.equal(failSnapRes.code, 0);
      const failSnap = JSON.parse(failSnapRes.stdout);
      assert.match(failSnap.windows.error, /BROKER_DOWN/);
      assert.equal(failSnap.squads.find((s) => s.name === 'checkout').seats[0].liveStatus, 'unknown');
      const failCard = await execCli(['admin', 'windows', `--cwd=${wsA}`], home);
      assert.match(failCard.stdout, /Could not read live windows/);
    } finally {
      delete process.env.FAKE_COMMS_FAIL;
    }
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    if (prevSquadsHome === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prevSquadsHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
