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
import { queryProjectMemory, recordLooseEnds } from '../src/memory.mjs';
import { canonicalizeWorkspace, getWorkspaceDir, resolveProjectIdentity } from '../src/paths.mjs';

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

    // 5. Park is plan-first (never persists parked before receipt!), then receipts commits parked cleanly
    const park1 = JSON.parse((await execCli(['park', 'checkout', '--note=API audit done', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(park1.squad.status, 'active'); // plan-first: still active until receipts!
    assert.equal(park1.alreadyParked, false);
    assert.deepEqual(park1.seatsToStop.map((s) => s.peerId), [peer1, peer2]);

    const parkRec = JSON.parse(
      (await execCli(['receipts', 'checkout', '--op=park', 'backend=closed', 'product-designer=closed', `--cwd=${wsA}`, '--json'], home)).stdout
    );
    assert.equal(parkRec.complete, true);
    assert.equal(parkRec.squad.status, 'parked');

    const park2 = JSON.parse((await execCli(['park', 'checkout', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(park2.alreadyParked, true);
    assert.deepEqual(park2.seatsToStop, []);

    // 6. Regroup plans waking parked seats, then receipts commits active
    const reg = JSON.parse((await execCli(['regroup', 'checkout', '--focus=Promo API', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(reg.squad.status, 'parked'); // plan-first until wake receipts!
    assert.equal(reg.seatsToWake.length, 2);
    const regRec = JSON.parse(
      (await execCli(['receipts', 'checkout', '--op=regroup', 'backend=woken', 'product-designer=woken', `--cwd=${wsA}`, '--json'], home)).stdout
    );
    assert.equal(regRec.complete, true);
    assert.equal(regRec.squad.status, 'active');

    // 7. Add pending seat + retire bound seats (pending-stop until receipts --op retire releases UUID!)
    const added = JSON.parse((await execCli(['add', 'checkout', 'ops:devops-engineer', '--runtime=pi', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(added.seat.role, 'ops');

    const ret1 = JSON.parse((await execCli(['retire', 'checkout', '--role=backend', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret1.stopTarget.peerId, peer1);
    assert.equal(ret1.seat.state, 'retiring');
    await execCli(['receipts', 'checkout', '--op=retire', `backend@${peer1}#${ret1.stopTarget.retireOpId}=closed`, `--cwd=${wsA}`, '--json'], home);

    const ret2 = JSON.parse((await execCli(['retire', 'checkout', '--role=product-designer', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret2.seat.state, 'retiring');
    // Retrying retire while still retiring returns stopTarget for interrupted-stop recovery
    const ret2Retry = JSON.parse((await execCli(['retire', 'checkout', '--role=product-designer', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret2Retry.alreadyRetired, true);
    assert.equal(ret2Retry.stopTarget.peerId, peer2);
    const ret2Done = JSON.parse((await execCli(['receipts', 'checkout', '--op=retire', `product-designer@${peer2}#${ret2.stopTarget.retireOpId}=closed`, `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(ret2Done.squad.status, 'preparing'); // only pending seat "ops" remains!

    // Retire last pending seat (unbound -> retires immediately) -> squad becomes "retired"; adding a new seat flips it back to "preparing"
    const ret3 = JSON.parse((await execCli(['retire', 'checkout', '--role=ops', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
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

    // 3. Retired UUID cannot be stolen while retiring; once receipts --op retire confirms closed, reuse never stops active seat B
    assert.equal((await execCli(['bind', 'keep', `backend=${u1}`, `--cwd=${wsA}`, '--json'], home)).code, 0);
    const keepRet = JSON.parse((await execCli(['retire', 'keep', '--role=backend', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    const stealWhileRetiring = await execCli(['bind', 'keep', `devops=${u1}`, `--cwd=${wsA}`, '--json'], home);
    assert.equal(stealWhileRetiring.code, 1, 'UUID must stay reserved while seat is retiring');
    assert.equal((await execCli(['receipts', 'keep', '--op=retire', `backend@${u1}#${keepRet.stopTarget.retireOpId}=closed`, `--cwd=${wsA}`, '--json'], home)).code, 0);
    assert.equal((await execCli(['bind', 'keep', `devops=${u1}`, `--cwd=${wsA}`, '--json'], home)).code, 0);
    const retryRetireA = JSON.parse((await execCli(['retire', 'keep', '--role=backend', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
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

    // 7. Cross-squad retired UUID stays reserved until stop receipt, then reuse never stops Squad B
    const uCross = '99999999-9999-4999-8999-999999999999';
    await execCli(['prepare', 'squad-a', 'backend-engineer', `--cwd=${wsA}`, '--json'], home);
    await execCli(['prepare', 'squad-b', 'backend-engineer', `--cwd=${wsA}`, '--json'], home);
    await execCli(['bind', 'squad-a', `backend=${uCross}`, `--cwd=${wsA}`, '--json'], home);
    const sqARet = JSON.parse((await execCli(['retire', 'squad-a', '--role=backend', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
    const crossSteal = await execCli(['bind', 'squad-b', `backend=${uCross}`, `--cwd=${wsA}`, '--json'], home);
    assert.equal(crossSteal.code, 1, 'Squad B must not claim Squad A UUID before retire stop receipt');
    await execCli(['receipts', 'squad-a', '--op=retire', `backend@${uCross}#${sqARet.stopTarget.retireOpId}=closed`, `--cwd=${wsA}`, '--json'], home);
    await execCli(['bind', 'squad-b', `backend=${uCross}`, `--cwd=${wsA}`, '--json'], home);
    const crossRetry = JSON.parse((await execCli(['retire', 'squad-a', '--role=backend', '--no-live', `--cwd=${wsA}`, '--json'], home)).stdout);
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
    assert.match(allView.stdout, /TRY IT IN 30 SECONDS/);
    assert.match(allView.stdout, /QUICK START/);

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

test('Pi /squads floating modal supports tabs, search, drill-down, create wizard, cancel-first confirm, and busy abort', async () => {
  const { root, home, wsA: ws } = makeTempEnv();

  const uBackend = '33333333-3333-4333-8333-333333333301';
  const uDesigner = '33333333-3333-4333-8333-333333333302';
  const callsLog = path.join(root, 'modal-comms-calls.jsonl');
  const fakeComms = path.join(root, 'fake-pi-comms-modal.mjs');

  fs.writeFileSync(
    fakeComms,
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'windows' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    brokerOnline: true,
    peers: [
      { id: ${JSON.stringify(uBackend)}, name: 'alpha.backend', runtime: 'pi', status: 'online', managed: true, cwd: ${JSON.stringify(ws)} },
      { id: ${JSON.stringify(uDesigner)}, name: 'alpha.designer', runtime: 'agy', status: 'offline', managed: false, cwd: ${JSON.stringify(ws)} },
    ],
  }));
  process.exit(0);
}
if (args[0] === 'windows' && args[1] === 'stop') {
  console.log(JSON.stringify({ ok: true, action: 'stop', stopped: [{ id: ${JSON.stringify(uBackend)} }] }));
  process.exit(0);
}
if (args[0] === 'windows' && args[1] === 'wake') {
  if (process.env.FAKE_SLOW_WAKE === '1') {
    setTimeout(() => {
      console.log(JSON.stringify({ ok: true, action: 'wake' }));
      process.exit(0);
    }, 5000);
  } else {
    console.log(JSON.stringify({ ok: true, action: 'wake', peer: { id: ${JSON.stringify(uDesigner)} } }));
    process.exit(0);
  }
}
`,
    'utf8',
  );
  fs.chmodSync(fakeComms, 0o755);

  const prevCommsBin = process.env.PI_COMMS_BIN;
  const prevSquadsHome = process.env.PI_SQUADS_HOME;
  process.env.PI_COMMS_BIN = fakeComms;
  process.env.PI_SQUADS_HOME = home;

  try {
    const prepRes = await execCli(
      ['prepare', 'alpha', 'backend:backend-engineer', 'designer:product-designer', '--goal=Ship floating Captain modal', `--cwd=${ws}`, '--json'],
      home,
    );
    assert.equal(prepRes.code, 0, prepRes.stdout || prepRes.stderr);
    const bindRes = await execCli(
      ['bind', 'alpha', `backend=${uBackend}`, `designer=${uDesigner}`, `--cwd=${ws}`, '--json'],
      home,
    );
    assert.equal(bindRes.code, 0, bindRes.stdout || bindRes.stderr);

    const { default: piSquadsExt } = await import('../extensions/pi-squads.mjs');
    const commands = new Map();
    piSquadsExt({ registerCommand: (name, def) => commands.set(name, def) });
    const squadsCmd = commands.get('squads');

    const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms));
    const waitFor = async (pred, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await flush(15);
      }
      throw new Error('Timed out waiting for modal state');
    };

    const runModalDriver = async (args, driver) => {
      let capturedOptions = null;
      let doneCalled = false;
      const notices = [];
      const handlerPromise = squadsCmd.handler(args, {
        cwd: ws,
        hasUI: true,
        mode: 'tui',
        ui: {
          notify: (msg) => notices.push(msg),
          custom: (factory, options) =>
            new Promise((resolve) => {
              capturedOptions = options;
              const tui = { requestRender() {}, terminal: { rows: 26 } };
              const theme = { fg: (_token, text) => text };
              const keys = { matches: (d, k) => k === 'tui.select.cancel' && d === '\x1b' };
              const comp = factory(tui, theme, keys, () => {
                doneCalled = true;
                resolve();
              });
              void Promise.resolve()
                .then(() => driver(comp, () => comp.render(88).join('\n')))
                .catch((err) => {
                  comp.dispose?.();
                  resolve(Promise.reject(err));
                });
            }),
        },
      });
      await handlerPromise;
      return { capturedOptions, doneCalled, notices };
    };

    // 1. Full interactive tour: Squads drill-down -> Experts search & create -> Windows confirm close -> Guide scroll -> Esc close
    const { capturedOptions, doneCalled } = await runModalDriver('', async (comp, screen) => {
      // Wait for initial busy load to finish and land on Squads list
      await waitFor(() => comp.mode === 'list' && comp.tab === 'squads');
      assert.match(screen(), /\[1 Squads\]/);
      assert.match(screen(), /alpha/);

      // Enter drills into alpha reader (with CHARTER.md preview)
      comp.handleInput('\r');
      await waitFor(() => comp.mode === 'reader' && comp.breadcrumb.includes('alpha'));
      assert.match(screen(), /SHARED GOAL & DECISIONS/);

      // Down arrow scrolls reader without exiting; Esc returns to Squads list (stays in modal!)
      comp.handleInput('\x1b[B');
      assert.equal(comp.mode, 'reader');
      comp.handleInput('\x1b');
      await waitFor(() => comp.mode === 'list' && comp.tab === 'squads');

      // Switch to tab 2 (Experts), test '/' search + Esc clears search (stays in modal)
      comp.handleInput('2');
      await waitFor(() => comp.mode === 'list' && comp.tab === 'experts');
      comp.handleInput('/');
      comp.handleInput('design');
      assert.match(screen(), /Search: design/);
      assert.match(screen(), /designer/);
      comp.handleInput('\x1b'); // clears search, does NOT close modal
      assert.equal(comp.mode, 'list');
      assert.equal(comp.searching, false);

      // Select '+ Create a new custom expert' (cursor is 0) and complete 4-step wizard
      comp.handleInput('\r');
      await waitFor(() => comp.mode === 'input' && comp.breadcrumb.includes('(1/4)'));
      comp.handleInput('qa-bot\r');
      await waitFor(() => comp.mode === 'input' && comp.breadcrumb.includes('(2/4)'));
      comp.handleInput('QA Bot\r');
      await waitFor(() => comp.mode === 'list' && comp.breadcrumb.includes('(3/4)'));
      comp.handleInput('\r'); // Pi
      await waitFor(() => comp.mode === 'input' && comp.breadcrumb.includes('(4/4)'));
      comp.handleInput('End-to-end checks\r');
      await waitFor(() => comp.mode === 'list' && comp.tab === 'experts' && comp.notice.includes('qa-bot'));
      assert.match(screen(), /qa-bot/);

      // Move cursor down once on Experts, switch to Windows (3), then back to Experts (2) to verify cursor memory
      comp.handleInput('\x1b[B');
      const rememberedIdx = comp.cursor;
      assert.equal(rememberedIdx, 1);
      comp.handleInput('3');
      await waitFor(() => comp.mode === 'list' && comp.tab === 'windows');
      comp.handleInput('2');
      await waitFor(() => comp.mode === 'list' && comp.tab === 'experts');
      assert.equal(comp.cursor, rememberedIdx);

      // Switch to Windows (3), open alpha.backend, choose Close window, verify cancel-first confirm, confirm with Right+Enter
      comp.handleInput('3');
      await waitFor(() => comp.mode === 'list' && comp.tab === 'windows');
      assert.match(screen(), /alpha\.backend/);
      comp.handleInput('\r');
      await waitFor(() => comp.mode === 'reader' && comp.breadcrumb.includes('alpha.backend'));
      comp.handleInput('\r'); // first action is Close window
      await waitFor(() => comp.mode === 'confirm');
      assert.equal(comp.readerActionIdx, 0); // Cancel is default
      comp.handleInput('\x1b[C'); // Right -> Close window
      comp.handleInput('\r');
      await waitFor(() => comp.mode === 'list' && comp.tab === 'windows' && comp.notice.includes('Closed alpha.backend'));

      // Switch to Guide (4), scroll down with PgDn, verify Enter does NOT close top-level Guide, then Esc closes cleanly
      comp.handleInput('4');
      await waitFor(() => comp.mode === 'reader' && comp.tab === 'guide');
      assert.match(screen(), /KEY TERMS/);
      assert.match(screen(), /Esc Close/);
      comp.handleInput('\x1b[6~'); // PageDown
      assert.ok(comp.readerScroll > 0);
      comp.handleInput('\r'); // should stay open on top-level Guide
      assert.equal(comp.mode, 'reader');
      comp.handleInput('\x1b');
    });

    assert.equal(capturedOptions?.overlay, true);
    assert.equal(capturedOptions?.overlayOptions?.anchor, 'center');
    assert.equal(doneCalled, true);
    assert.equal(fs.existsSync(path.join(home, 'experts', 'qa-bot.md')), true);

    const modalCalls = fs.readFileSync(callsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(modalCalls.some((c) => c[0] === 'windows' && c[1] === 'stop' && c.includes(`--target=${uBackend}`)));

    // 2. Slow wake in busy state can be cancelled cleanly with Esc; also verify r refresh, a toggleAll, Ctrl+C during search, and tail-scroll input
    process.env.FAKE_SLOW_WAKE = '1';
    try {
      await runModalDriver('windows', async (comp, screen) => {
        await waitFor(() => comp.mode === 'list' && comp.tab === 'windows');
        comp.handleInput('\x1b[B'); // select alpha.designer (offline)
        comp.handleInput('\r');
        await waitFor(() => comp.mode === 'reader' && comp.breadcrumb.includes('alpha.designer'));
        comp.handleInput('\r'); // Wake window -> enters busy
        await waitFor(() => comp.mode === 'busy');
        comp.handleInput('\x1b'); // Cancel in-flight wake!
        await waitFor(() => comp.mode === 'list' && comp.tab === 'windows' && comp.notice.includes('Cancelled'));

        // r refreshes cleanly through busy
        comp.handleInput('r');
        await waitFor(() => comp.mode === 'list' && comp.tab === 'windows' && comp.notice.includes('Refreshed'));

        // Switch to Squads, toggle all/current with 'a', verify Ctrl+C during search closes modal
        comp.handleInput('1');
        await waitFor(() => comp.mode === 'list' && comp.tab === 'squads');
        comp.handleInput('a');
        await waitFor(() => comp.mode === 'list' && comp.notice.includes('all projects'));

        // Check every rendered line width <= 88 even with ANSI theme
        for (const line of comp.render(88)) {
          assert.ok([...line.replace(/\x1b\[[0-9;]*m/g, '')].length <= 88);
        }

        // Ctrl+C while searching closes modal immediately (not swallowed by clear-search)
        comp.handleInput('/');
        comp.handleInput('alp');
        assert.equal(comp.searching, true);
        assert.match(screen(), /Search: alp/);
        comp.handleInput('\x03');
      });
    } finally {
      delete process.env.FAKE_SLOW_WAKE;
    }
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    if (prevSquadsHome === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prevSquadsHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Pi /squads modal Windows tab supports leftover banner, Take over here, Take over squad, and c Clean up', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const selfId = '44444444-4444-4444-8444-444444444400';
  const uOrphan1 = '44444444-4444-4444-8444-444444444401';
  const uOrphan2 = '44444444-4444-4444-8444-444444444402';
  const callsLog = path.join(root, 'lineage-modal-calls.jsonl');
  const fakeComms = path.join(root, 'fake-pi-comms-lineage.mjs');

  fs.writeFileSync(
    fakeComms,
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'windows' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    brokerOnline: true,
    leftoverSummary: { orphanedLiveCount: 1, staleDeadCount: 1, brokenLinkCount: 0 },
    peers: [
      { id: ${JSON.stringify(uOrphan1)}, name: 'alpha.backend', runtime: 'pi', status: 'online', managed: true, ownership: 'orphan', ownerName: 'yesterday-main', cwd: ${JSON.stringify(ws)} },
      { id: ${JSON.stringify(uOrphan2)}, name: 'alpha.designer', runtime: 'agy', status: 'offline', managed: false, ownership: 'orphan', ownerName: 'yesterday-main', cwd: ${JSON.stringify(ws)} },
    ],
  }));
  process.exit(0);
}
if (args[0] === 'windows' && args[1] === 'takeover') {
  console.log(JSON.stringify({
    ok: true,
    action: 'taken_over',
    newOwnerId: ${JSON.stringify(selfId)},
    takenOver: [
      { id: ${JSON.stringify(uOrphan1)}, name: 'alpha.backend', runtime: 'pi', status: 'online', autoApproveEligible: true, revoked: false },
      { id: ${JSON.stringify(uOrphan2)}, name: 'alpha.designer', runtime: 'agy', status: 'offline', autoApproveEligible: false, revoked: false },
    ],
  }));
  process.exit(0);
}
if (args[0] === 'windows' && args[1] === 'cleanup') {
  const mode = args.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) || 'scan';
  if (mode === 'scan') {
    console.log(JSON.stringify({
      ok: true,
      action: 'cleanup',
      mode: 'scan',
      orphanedLive: [{ id: ${JSON.stringify(uOrphan1)}, name: 'alpha.backend', runtime: 'pi', previousOwnerName: 'yesterday-main' }],
      staleDead: [{ runtime: 'pi', launchId: 'dead-1', name: 'crashed-bot' }],
      brokenLinks: [],
      activeProtectedCount: 2,
    }));
    process.exit(0);
  }
  console.log(JSON.stringify({
    ok: true,
    action: 'cleanup',
    mode,
    closed: mode === 'close_orphans' ? [{ id: ${JSON.stringify(uOrphan1)}, name: 'alpha.backend', runtime: 'pi' }] : [],
    takenOver: [],
    prunedCount: 1,
    repairedCount: 0,
    activeProtectedCount: 2,
  }));
  process.exit(0);
}
`,
    'utf8',
  );
  fs.chmodSync(fakeComms, 0o755);

  const prevCommsBin = process.env.PI_COMMS_BIN;
  const prevSquadsHome = process.env.PI_SQUADS_HOME;
  process.env.PI_COMMS_BIN = fakeComms;
  process.env.PI_SQUADS_HOME = home;

  try {
    await execCli(['prepare', 'alpha', 'backend:backend-engineer', 'designer:product-designer', `--cwd=${ws}`, '--json'], home);
    await execCli(['bind', 'alpha', `backend=${uOrphan1}`, `designer=${uOrphan2}`, `--cwd=${ws}`, '--json'], home);

    const { default: piSquadsExt } = await import('../extensions/pi-squads.mjs');
    const commands = new Map();
    const emitted = [];
    piSquadsExt({
      registerCommand: (name, def) => commands.set(name, def),
      events: { emit: (ev, payload) => emitted.push({ ev, payload }) },
    });
    const squadsCmd = commands.get('squads');

    const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms));
    const waitFor = async (pred, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await flush(15);
      }
      throw new Error('Timed out waiting for modal state');
    };

    await squadsCmd.handler('windows', {
      cwd: ws,
      hasUI: true,
      mode: 'tui',
      sessionManager: { getSessionId: () => selfId },
      ui: {
        notify: () => {},
        custom: (factory) =>
          new Promise((resolve, reject) => {
            const tui = { requestRender() {}, terminal: { rows: 28 } };
            const theme = { fg: (_t, text) => text };
            const keys = { matches: (d, k) => k === 'tui.select.cancel' && d === '\x1b' };
            const comp = factory(tui, theme, keys, resolve);
            const screen = () => comp.render(92).join('\n');
            void (async () => {
              await waitFor(() => comp.mode === 'list' && comp.tab === 'windows');
              // Leftover banner appears automatically at top of Windows tab
              assert.match(screen(), /leftover item\(s\) need cleanup/);
              assert.match(screen(), /No boss \(was yesterday-main\)/);

              // Press 'c' -> opens Clean Up Leftovers card with Cancel selected first
              comp.handleInput('c');
              await waitFor(() => comp.mode === 'reader' && comp.breadcrumb.includes('Clean Up Leftovers'));
              assert.equal(comp.readerActionIdx, 0); // Cancel-first
              assert.match(screen(), /Active teams \(2 window\(s\)\) will NOT be touched/);
              comp.handleInput('\x1b[C'); // Right -> Close leftovers & tidy up
              comp.handleInput('\r');
              await waitFor(() => comp.mode === 'list' && comp.notice.includes('Cleanup done'));

              // Select alpha.backend (row 1, right below banner) -> Take over "alpha" squad (second button)
              comp.handleInput('\x1b[B');
              comp.handleInput('\r');
              await waitFor(() => comp.mode === 'reader' && comp.breadcrumb.includes('alpha.backend'));
              assert.match(screen(), /Take over here/);
              assert.match(screen(), /Take over "alpha" squad/);
              comp.handleInput('\x1b[C'); // Right -> Take over "alpha" squad
              comp.handleInput('\r');
              await waitFor(() => comp.mode === 'list' && comp.notice.includes('Took over whole "alpha" squad'));
              comp.handleInput('\x1b');
            })().catch((err) => {
              comp.dispose?.();
              reject(err);
            });
          }),
      },
    });

    const calls = fs.readFileSync(callsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(calls.some((c) => c[0] === 'windows' && c[1] === 'cleanup' && c.includes('--mode=close_orphans')));
    assert.ok(
      calls.some(
        (c) =>
          c[0] === 'windows' &&
          c[1] === 'takeover' &&
          c.includes(`--to=${selfId}`) &&
          c.includes(`--target=${uOrphan1}`) &&
          c.includes(`--target=${uOrphan2}`),
      ),
    );
    assert.ok(emitted.some((e) => e.ev === 'pi-comms:approve-taken-over' && e.payload.items.length === 2));
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    if (prevSquadsHome === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prevSquadsHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pi-squads doctor and compatibility check explain pre-0.6.1 pi-comms clearly and show starter prompt', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const oldDir = path.join(root, 'old-pi-comms');
  const oldDist = path.join(oldDir, 'dist', 'antigravity');
  fs.mkdirSync(oldDist, { recursive: true });
  fs.writeFileSync(path.join(oldDir, 'package.json'), JSON.stringify({ name: 'pi-comms', version: '0.4.4' }));
  const oldBin = path.join(oldDist, 'cli.js');
  fs.writeFileSync(
    oldBin,
    `#!/usr/bin/env node
console.error('Error: unexpected argument "windows".\\nPrompts are read only from -p/--print, -i/--prompt-interactive, or stdin.');
process.exit(1);
`,
    'utf8',
  );
  fs.chmodSync(oldBin, 0o755);

  const newDir = path.join(root, 'new-pi-comms');
  const newDist = path.join(newDir, 'dist', 'antigravity');
  fs.mkdirSync(newDist, { recursive: true });
  fs.writeFileSync(path.join(newDir, 'package.json'), JSON.stringify({ name: 'pi-comms', version: '0.6.1' }));
  const newBin = path.join(newDist, 'pi-comms.js');
  fs.writeFileSync(
    newBin,
    `#!/usr/bin/env node
console.log(JSON.stringify({ ok: true, brokerOnline: true, peers: [], leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 } }));
`,
    'utf8',
  );
  fs.chmodSync(newBin, 0o755);

  const prevCommsBin = process.env.PI_COMMS_BIN;
  const prevHome = process.env.HOME;
  try {
    process.env.HOME = root; // Isolate from host ~/.gemini plugins
    process.env.PI_COMMS_BIN = oldBin;
    const badRes = await execCli(['doctor', `--cwd=${ws}`, '--json'], home);
    assert.equal(badRes.code, 1);
    const badJson = JSON.parse(badRes.stdout);
    assert.equal(badJson.ready, false);
    assert.equal(badJson.piComms.version, '0.4.4');
    assert.match(badJson.piComms.error, /Outdated pi-comms detected \(v0\.4\.4/);
    assert.match(badJson.piComms.error, /v0\.6\.1\+/);
    assert.match(badJson.piComms.error, /pi install npm:pi-comms/);
    assert.doesNotMatch(badJson.piComms.error, /Prompts are read only/);

    process.env.PI_COMMS_BIN = newBin;
    const goodRes = await execCli(['doctor', `--cwd=${ws}`, '--json'], home);
    assert.equal(goodRes.code, 0);
    const goodJson = JSON.parse(goodRes.stdout);
    assert.equal(goodJson.ready, true);
    assert.equal(goodJson.piComms.version, '0.6.1');
    assert.match(goodJson.starterPrompt, /Walk me through opening one teammate/);

    const emptyCard = await execCli(['admin', 'squads', `--cwd=${ws}`], home);
    assert.equal(emptyCard.code, 0);
    assert.match(emptyCard.stdout, /30-second test/);
    assert.match(emptyCard.stdout, /Walk me through opening one teammate/);
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2a: linked Git worktrees share Project Memory with separate Checkout folders, plus non-Git reconnect', async () => {
  const { root, home, wsB: unrelatedDir } = makeTempEnv();
  const mainRepo = path.join(root, 'repo-main');
  const worktreeB = path.join(root, 'repo-wt-feature');
  const nonGitOld = path.join(root, 'plain-old');
  const nonGitMoved = path.join(root, 'plain-moved');
  fs.mkdirSync(mainRepo, { recursive: true });
  fs.mkdirSync(nonGitOld, { recursive: true });

  const prevHome = process.env.PI_SQUADS_HOME;
  process.env.PI_SQUADS_HOME = home;
  try {
    // Initialize a real Git repo + linked worktree
    execFileSync('git', ['init', '-b', 'main'], { cwd: mainRepo, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepo, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: mainRepo, stdio: 'pipe' });
    fs.writeFileSync(path.join(mainRepo, 'app.txt'), 'v1\n', 'utf8');
    execFileSync('git', ['add', 'app.txt'], { cwd: mainRepo, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'pipe' });
    execFileSync('git', ['worktree', 'add', '-b', 'feat-b', worktreeB], { cwd: mainRepo, stdio: 'pipe' });

    const idMain = resolveProjectIdentity(mainRepo);
    const idWt = resolveProjectIdentity(worktreeB);
    const idOther = resolveProjectIdentity(unrelatedDir);

    assert.equal(idMain.anchorKind, 'git-common-dir');
    assert.equal(idWt.anchorKind, 'git-common-dir');
    assert.equal(idMain.projectKey, idWt.projectKey, 'linked worktrees must share one projectKey');
    assert.notEqual(idMain.projectKey, idOther.projectKey, 'unrelated folder must have a separate projectKey');
    assert.notEqual(getWorkspaceDir(mainRepo), getWorkspaceDir(worktreeB), 'checkouts must keep separate squad folders');

    // Dirty mainRepo, prepare squad + checkpoint with loose end
    fs.writeFileSync(path.join(mainRepo, 'app.txt'), 'v1-dirty\n', 'utf8');
    const prepA = JSON.parse((await execCli(['prepare', 'alpha', 'backend:backend-engineer', `--cwd=${mainRepo}`, '--json'], home)).stdout);
    const cpA = JSON.parse(
      (
        await execCli(
          [
            'checkpoint',
            'alpha',
            '--summary=Audited checkout',
            '--loose-end=Add webhook retry backoff',
            '--area=checkout',
            `--cwd=${mainRepo}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(cpA.ok, true);
    assert.equal(cpA.checkpoint.checkoutEvidence.branch, 'main');
    assert.equal(cpA.checkpoint.checkoutEvidence.dirty, true);
    assert.ok(cpA.checkpoint.checkoutEvidence.commit.length >= 7);

    // Prepare squad in linked worktree B -> sees loose end from worktree A tagged fromOtherCheckout: true!
    const prepB = JSON.parse(
      (await execCli(['prepare', 'beta', 'backend:backend-engineer', '--area=checkout', `--cwd=${worktreeB}`, '--json'], home)).stdout,
    );
    assert.equal(prepB.squad.projectKey, prepA.squad.projectKey);
    assert.notEqual(prepB.squad.squadDir, prepA.squad.squadDir);
    assert.equal(prepB.memoryBrief.looseEnds.length, 1);
    assert.equal(prepB.memoryBrief.looseEnds[0].text, 'Add webhook retry backoff');
    assert.equal(prepB.memoryBrief.looseEnds[0].fromOtherCheckout, true);

    // Unrelated folder sees zero loose ends from the Git repo
    const memOther = JSON.parse((await execCli(['memory', 'show', `--cwd=${unrelatedDir}`, '--json'], home)).stdout);
    assert.equal(memOther.totalOpenLooseEnds, 0);

    // Non-Git folder move + one-step memory reconnect preserves memory without redirecting live squads
    const recOld = JSON.parse(
      (await execCli(['memory', 'loose-end', 'Verify non-git deploy script', `--cwd=${nonGitOld}`, '--json'], home)).stdout,
    );
    const oldProjectKey = recOld.projectKey;
    const prepOld = JSON.parse((await execCli(['prepare', 'legacy', 'backend:backend-engineer', `--cwd=${nonGitOld}`, '--json'], home)).stdout);
    fs.renameSync(nonGitOld, nonGitMoved);

    const beforeReconnect = JSON.parse((await execCli(['memory', 'show', `--cwd=${nonGitMoved}`, '--json'], home)).stdout);
    assert.equal(beforeReconnect.totalOpenLooseEnds, 0);

    const recon = JSON.parse(
      (await execCli(['memory', 'reconnect', oldProjectKey, `--cwd=${nonGitMoved}`, '--json'], home)).stdout,
    );
    assert.equal(recon.ok, true);
    assert.equal(recon.projectKey, oldProjectKey);

    const afterReconnect = JSON.parse((await execCli(['memory', 'show', `--cwd=${nonGitMoved}`, '--json'], home)).stdout);
    assert.equal(afterReconnect.projectKey, oldProjectKey);
    assert.equal(afterReconnect.reconnected, true);
    assert.equal(afterReconnect.totalOpenLooseEnds, 1);
    assert.equal(afterReconnect.looseEnds[0].text, 'Verify non-git deploy script');
    // Old squad file remains untouched at its original checkout path
    assert.equal(fs.existsSync(path.join(prepOld.squad.squadDir, 'squad.json')), true);
  } finally {
    if (prevHome === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2a: shared cross-checkout peer-claim lock prevents concurrent duplicate UUID bind and parked UUID theft', async () => {
  const { root, home, wsA, wsB } = makeTempEnv();
  const sharedUuid = '22222222-2222-4222-8222-222222222222';
  const parkedUuid = '33333333-3333-4333-8333-333333333333';
  try {
    await execCli(['prepare', 'squad-a', 'backend:backend-engineer', `--cwd=${wsA}`, '--json'], home);
    await execCli(['prepare', 'squad-b', 'backend:backend-engineer', `--cwd=${wsB}`, '--json'], home);

    // Concurrent cross-checkout bind race on the exact same UUID -> strictly 1 winner, 1 rejection
    const runSub = (squad, ws) =>
      execFileAsync(process.execPath, [BIN_PATH, 'bind', squad, `backend=${sharedUuid}`, `--cwd=${ws}`, '--json'], {
        env: { ...process.env, PI_SQUADS_HOME: home },
      })
        .then((r) => ({ ok: true, out: JSON.parse(r.stdout) }))
        .catch((err) => ({ ok: false, out: JSON.parse(err.stdout || '{}') }));

    const [r1, r2] = await Promise.all([runSub('squad-a', wsA), runSub('squad-b', wsB)]);
    const winners = [r1, r2].filter((r) => r.ok);
    const losers = [r1, r2].filter((r) => !r.ok);
    assert.equal(winners.length, 1, 'exactly one concurrent cross-checkout bind must win');
    assert.equal(losers.length, 1, 'the losing concurrent bind must be rejected');
    assert.match(losers[0].out.error.message, /already claimed/i);

    // Parked squad (non-retired) STILL blocks another checkout's squad from claiming its UUID
    await execCli(['prepare', 'parked-one', 'backend:backend-engineer', `--cwd=${wsA}`, '--json'], home);
    await execCli(['bind', 'parked-one', `backend=${parkedUuid}`, `--cwd=${wsA}`, '--json'], home);
    await execCli(['park', 'parked-one', '--no-live', `--cwd=${wsA}`, '--json'], home);
    const parkRes = JSON.parse((await execCli(['receipts', 'parked-one', '--op=park', 'backend=closed', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(parkRes.squad.status, 'parked');

    await execCli(['prepare', 'thief', 'backend:backend-engineer', `--cwd=${wsB}`, '--json'], home);
    const stealRes = await execCli(['bind', 'thief', `backend=${parkedUuid}`, `--cwd=${wsB}`, '--json'], home);
    assert.equal(stealRes.code, 1);
    assert.match(stealRes.stdout, /already claimed.*parked-one/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2a: full Continuity Loop — frozen brief, Checkpoint, replacement seat, Work-Aware Finish, partial retry, read-only archive', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const selfId = '11111111-1111-4111-8111-111111111111';
  const otherBoss = '99999999-9999-4999-8999-999999999999';
  const uBackend = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const uDesigner = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const uReviewer = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
  const uForeign = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4';

  const fakeComms = path.join(root, 'fake-pi-comms');
  fs.writeFileSync(
    fakeComms,
    `#!/usr/bin/env node
console.log(JSON.stringify({
  ok: true,
  brokerOnline: true,
  peers: [
    { id: ${JSON.stringify(uBackend)}, name: 'checkout.backend', runtime: 'pi', status: 'online', busy: true, ownerId: ${JSON.stringify(selfId)}, ownerName: 'Main', ownerAlive: true },
    { id: ${JSON.stringify(uDesigner)}, name: 'checkout.designer', runtime: 'agy', status: 'online', busy: false, ownerId: ${JSON.stringify(selfId)}, ownerName: 'Main', ownerAlive: true },
    { id: ${JSON.stringify(uReviewer)}, name: 'checkout.reviewer', runtime: 'pi', status: 'offline', busy: false, ownerId: ${JSON.stringify(selfId)}, ownerName: 'Main', ownerAlive: true },
    { id: ${JSON.stringify(uForeign)}, name: 'checkout.ops', runtime: 'pi', status: 'online', busy: false, ownerId: ${JSON.stringify(otherBoss)}, ownerName: 'OtherChat', ownerAlive: true },
  ],
  leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
}));
`,
    'utf8',
  );
  fs.chmodSync(fakeComms, 0o755);

  const prevCommsBin = process.env.PI_COMMS_BIN;
  process.env.PI_COMMS_BIN = fakeComms;
  try {
    // 1. Prepare writes BOTH frozen members/<role>.brief.md AND writable members/<role>.md
    const prep = JSON.parse(
      (
        await execCli(
          [
            'prepare',
            'checkout',
            'backend:backend-engineer',
            'designer:product-designer',
            '--goal=Redesign checkout',
            '--area=checkout',
            '--done-when=Tests green and API audited',
            `--cwd=${ws}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(prep.ok, true);
    assert.equal(prep.squad.schema, 2);
    assert.ok(prep.squad.missionId);
    const backendSeat = prep.squad.seats.find((s) => s.role === 'backend');
    assert.ok(backendSeat.briefPath.endsWith(path.join('members', 'backend.md')));
    assert.ok(backendSeat.frozenBriefPath.endsWith(path.join('members', 'backend.brief.md')));
    assert.equal(fs.existsSync(backendSeat.briefPath), true);
    assert.equal(fs.existsSync(backendSeat.frozenBriefPath), true);
    assert.match(fs.readFileSync(backendSeat.frozenBriefPath, 'utf8'), /Frozen Launch Brief/);
    assert.match(fs.readFileSync(backendSeat.briefPath, 'utf8'), /Personal Notebook/);

    await execCli(['bind', 'checkout', `backend=${uBackend}`, `designer=${uDesigner}`, `--cwd=${ws}`, '--json'], home);

    // 2. Checkpoint: keeps windows open (nextAction: 'continue'), records loose end, builds replacementBriefText
    const cp = JSON.parse(
      (
        await execCli(
          [
            'checkpoint',
            'checkout',
            '--summary=API audit done; UI copy pending',
            '--done=Audited payment endpoints',
            '--in-progress=Drafting error states',
            '--loose-end=Add idempotency key test for retries',
            '--area=checkout',
            `--cwd=${ws}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(cp.ok, true);
    assert.equal(cp.nextAction, 'continue');
    assert.equal(cp.squad.status, 'active');
    assert.equal(fs.existsSync(cp.checkpoint.filePath), true);
    assert.equal(cp.checkpoint.looseEnds.length, 1);
    assert.equal(cp.checkpoint.looseEnds[0].id, 'LE-001');
    assert.match(cp.replacementBriefText, /API audit done; UI copy pending/);
    assert.match(cp.replacementBriefText, /CP-001/);
    assert.match(fs.readFileSync(cp.checkpoint.filePath, 'utf8'), /LE-001/);

    // 3. Add replacement / reviewer seat -> automatically receives latestCheckpoint replacement brief!
    const added = JSON.parse(
      (await execCli(['add', 'checkout', 'security-reviewer', '--role=reviewer', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(added.ok, true);
    assert.match(added.spawnSpec.kickoffText, /Checkpoint/i);
    assert.match(added.spawnSpec.kickoffText, /API audit done; UI copy pending/);

    // Also add a foreign-owned seat to prove finish --preview flags foreign ownership
    await execCli(['add', 'checkout', 'devops-engineer', '--role=ops', `--cwd=${ws}`, '--json'], home);
    await execCli(['bind', 'checkout', `reviewer=${uReviewer}`, `ops=${uForeign}`, `--cwd=${ws}`, '--json'], home);

    // 4. Work-Aware Finish Preview flags busy, unconfirmed, foreign, and already-closed accurately
    const prev = JSON.parse(
      (await execCli(['finish', 'checkout', '--preview', `--caller-id=${selfId}`, `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(prev.ok, true);
    assert.equal(prev.busySeats.length, 1);
    assert.equal(prev.busySeats[0].role, 'backend');
    assert.equal(prev.unconfirmedSeats.length, 1); // designer is idle/open without confirmed handback
    assert.equal(prev.unconfirmedSeats[0].role, 'designer');
    assert.equal(prev.foreignSeats.length, 1);
    assert.equal(prev.foreignSeats[0].role, 'ops');
    assert.equal(prev.alreadyClosedSeats.length, 1);
    assert.equal(prev.alreadyClosedSeats[0].role, 'reviewer');
    assert.deepEqual(
      prev.seatsToStop.map((s) => s.role).sort(),
      ['backend', 'designer'],
      'already-closed reviewer and foreign ops must not be in seatsToStop',
    );
    assert.ok(prev.warnings.some((w) => /still working/i.test(w)));
    assert.ok(prev.warnings.some((w) => /open under OtherChat/i.test(w)));

    // 5. Begin Finish -> seals CLOSEOUT.md + syncs loose end + opt-in lesson BEFORE stops
    const fin1 = JSON.parse(
      (
        await execCli(
          [
            'finish',
            'checkout',
            '--outcome=met',
            '--summary=Checkout redesign ready to ship',
            '--change=Updated payment retry logic',
            '--loose-end=Remove legacy checkout feature flag after rollout',
            '--lesson=Always include idempotency keys on payment retries',
            '--area=checkout',
            `--caller-id=${selfId}`,
            `--cwd=${ws}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(fin1.ok, true);
    assert.equal(fin1.resumedRetry, false);
    assert.equal(fin1.squad.status, 'closeout_incomplete');
    assert.equal(fin1.closeout.workOutcome, 'met');
    assert.equal(fin1.closeout.closureState, 'incomplete');
    assert.equal(fs.existsSync(fin1.closeout.filePath), true);
    assert.equal(fin1.looseEndResult.recorded.length, 1);
    assert.equal(fin1.lessonResult.recorded.length, 1);
    assert.deepEqual(
      fin1.seatsToStop.map((s) => s.role).sort(),
      ['backend', 'designer'],
    );

    // 6. Partial finish-confirm -> backend closed, designer failed -> stays closeout_incomplete with designer + unresolved foreign ops remaining!
    const conf1 = JSON.parse(
      (await execCli(['finish-confirm', 'checkout', 'backend=closed', 'designer=failed', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(conf1.ok, true);
    assert.equal(conf1.complete, false);
    assert.equal(conf1.squad.status, 'closeout_incomplete');
    assert.deepEqual(conf1.remainingStops.map((s) => s.role).sort(), ['designer', 'ops']);
    assert.equal(conf1.remainingStops.find((s) => s.role === 'ops').disposition, 'needs_takeover');

    // Roster is frozen during closeout_incomplete (cannot add/bind/checkpoint/park!)
    const blockedAddDuringClose = await execCli(['add', 'checkout', 'frontend-engineer', `--cwd=${ws}`, '--json'], home);
    assert.equal(blockedAddDuringClose.code, 1);
    assert.match(blockedAddDuringClose.stdout, /sealed closeout in progress/i);

    // 7. Retry finish -> idempotent: same closeoutId, ONLY designer in stoppable seatsToStop (ops still needs_takeover), zero duplicate loose ends or lessons!
    const finRetry = JSON.parse(
      (
        await execCli(
          [
            'finish',
            'checkout',
            '--outcome=met',
            '--summary=Checkout redesign ready to ship',
            '--loose-end=Remove legacy checkout feature flag after rollout',
            '--lesson=Always include idempotency keys on payment retries',
            '--area=checkout',
            `--caller-id=${selfId}`,
            `--cwd=${ws}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(finRetry.ok, true);
    assert.equal(finRetry.resumedRetry, true);
    assert.equal(finRetry.closeout.closeoutId, fin1.closeout.closeoutId);
    assert.deepEqual(finRetry.seatsToStop.map((s) => s.role), ['designer']);

    // 8. Closing designer alone keeps closeout_incomplete until foreign ops is taken over or explicitly accepted_open
    const confDesignerOnly = JSON.parse(
      (await execCli(['finish-confirm', 'checkout', 'designer=closed', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(confDesignerOnly.complete, false);
    assert.equal(confDesignerOnly.squad.status, 'closeout_incomplete');
    assert.deepEqual(confDesignerOnly.remainingStops.map((s) => s.role), ['ops']);

    const conf2 = JSON.parse(
      (await execCli(['finish-confirm', 'checkout', 'ops=accepted_open', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(conf2.ok, true);
    assert.equal(conf2.complete, true);
    assert.equal(conf2.squad.status, 'finished');
    assert.equal(conf2.closeout.closureState, 'complete');

    // 9. Finished squad rejects further mutations (read-only archive)
    const badCp = await execCli(['checkpoint', 'checkout', '--summary=late', `--cwd=${ws}`, '--json'], home);
    assert.equal(badCp.code, 1);
    assert.match(badCp.stdout, /archived read-only/i);
    const badAdd = await execCli(['add', 'checkout', 'frontend-engineer', `--cwd=${ws}`, '--json'], home);
    assert.equal(badAdd.code, 1);
    assert.match(badAdd.stdout, /archived read-only/i);

    // 10. Next squad prepared in this project sees each loose end EXACTLY ONCE + the approved lesson
    const nextPrep = JSON.parse(
      (await execCli(['prepare', 'checkout-v2', 'backend:backend-engineer', '--area=checkout', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(nextPrep.ok, true);
    const flagMatches = nextPrep.memoryBrief.looseEnds.filter((l) => /legacy checkout feature flag/i.test(l.text));
    assert.equal(flagMatches.length, 1, 'retry must never duplicate loose ends');
    assert.equal(nextPrep.memoryBrief.totalOpenLooseEnds, 2); // LE-001 from checkpoint + LE-002 from finish
    assert.equal(nextPrep.memoryBrief.lessons.length, 1);
    assert.match(nextPrep.memoryBrief.lessons[0].text, /idempotency keys/i);
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2a: Part 5 memory enforces zero-resurrection loose ends, lesson replace/retire, and bounded area-ranked retrieval', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const prevHome = process.env.PI_SQUADS_HOME;
  process.env.PI_SQUADS_HOME = home;
  try {
    // 1. Record a loose end with an explicit sourceCandidateKey, resolve it as done, then replay -> NEVER resurrects!
    const first = recordLooseEnds({
      cwd: ws,
      items: [{ text: 'Add rate-limit alert', area: 'checkout', sourceCandidateKey: 'mission-1:le-rate' }],
      source: { type: 'checkpoint', squad: 'alpha' },
    });
    assert.equal(first.recorded.length, 1);
    const leId = first.recorded[0].id;
    assert.equal(leId, 'LE-001');

    const resolved = JSON.parse(
      (await execCli(['memory', 'resolve', leId, '--status=done', '--note=Shipped in PR 12', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(resolved.ok, true);
    assert.equal(resolved.looseEnd.status, 'done');

    const replay = recordLooseEnds({
      cwd: ws,
      items: [{ text: 'Add rate-limit alert', area: 'checkout', sourceCandidateKey: 'mission-1:le-rate' }],
      source: { type: 'closeout', squad: 'alpha' },
    });
    assert.equal(replay.recorded.length, 0);
    assert.equal(replay.updated.length, 0);
    assert.equal(replay.skippedClosed.length, 1);
    assert.equal(replay.skippedClosed[0].status, 'done');

    // 2. Bounded retrieval across multiple areas + area counts
    for (let i = 1; i <= 4; i += 1) {
      await execCli(['memory', 'loose-end', `Checkout follow-up ${i}`, '--area=checkout', `--cwd=${ws}`, '--json'], home);
    }
    for (let i = 1; i <= 3; i += 1) {
      await execCli(['memory', 'loose-end', `Auth follow-up ${i}`, '--area=auth', `--cwd=${ws}`, '--json'], home);
    }

    const q = queryProjectMemory({ cwd: ws, area: 'checkout', maxLooseEndsShown: 2, maxLessonsShown: 2 });
    assert.equal(q.totalOpenLooseEnds, 7);
    assert.equal(q.looseEnds.length, 2);
    assert.ok(q.looseEnds.every((l) => l.area === 'checkout'), 'exact area must rank first');
    assert.equal(q.hiddenMatchingLooseEndsCount, 2);
    assert.equal(q.otherAreasOpenCount, 3);
    assert.equal(q.openCountsByArea.checkout, 4);
    assert.equal(q.openCountsByArea.auth, 3);

    // 3. Approved lessons: replace and retire exclude outdated lessons from retrieval
    const ls1 = JSON.parse(
      (await execCli(['memory', 'lesson', 'Old retry rule', '--area=checkout', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    const ls2 = JSON.parse(
      (await execCli(['memory', 'lesson', 'Whole-project rule', '--area=general', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    const ls3 = JSON.parse(
      (await execCli(['memory', 'lesson', 'Auth token rule', '--area=auth', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    const rep = JSON.parse(
      (
        await execCli(
          ['memory', 'replace-lesson', ls1.recorded[0].id, 'New backoff retry rule', '--area=checkout', `--cwd=${ws}`, '--json'],
          home,
        )
      ).stdout,
    );
    assert.equal(rep.ok, true);
    assert.equal(rep.replaced.status, 'superseded');
    assert.equal(rep.lesson.text, 'New backoff retry rule');

    const ret = JSON.parse(
      (await execCli(['memory', 'retire-lesson', ls3.recorded[0].id, '--reason=Obsolete', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(ret.ok, true);
    assert.equal(ret.lesson.status, 'retired');

    const qLessons = queryProjectMemory({ cwd: ws, area: 'checkout', maxLessonsShown: 5 });
    assert.equal(qLessons.totalActiveLessons, 2);
    assert.equal(qLessons.lessons[0].text, 'New backoff retry rule', 'exact-area lesson must rank before general');
    assert.equal(qLessons.lessons[1].text, 'Whole-project rule');
    assert.ok(!qLessons.lessons.some((l) => l.text === 'Old retry rule' || l.text === 'Auth token rule'));
    assert.ok(ls2.recorded[0].id);
  } finally {
    if (prevHome === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2a: unified Work + Window reconciliation matches across status CLI and admin Dashboard', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const selfId = '11111111-1111-4111-8111-111111111111';
  const otherBoss = '88888888-8888-4888-8888-888888888888';
  const uMine = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
  const uForeign = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';
  const uMissing = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3';

  const fakeComms = path.join(root, 'fake-pi-comms');
  fs.writeFileSync(
    fakeComms,
    `#!/usr/bin/env node
console.log(JSON.stringify({
  ok: true,
  brokerOnline: true,
  peers: [
    { id: ${JSON.stringify(uMine)}, name: 'sync-team.backend', runtime: 'pi', status: 'online', busy: true, ownerId: ${JSON.stringify(selfId)}, ownerName: 'Main', ownerAlive: true },
    { id: ${JSON.stringify(uForeign)}, name: 'sync-team.designer', runtime: 'agy', status: 'online', busy: false, ownerId: ${JSON.stringify(otherBoss)}, ownerName: 'OtherBoss', ownerAlive: true },
  ],
  leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
}));
`,
    'utf8',
  );
  fs.chmodSync(fakeComms, 0o755);

  const prevCommsBin = process.env.PI_COMMS_BIN;
  process.env.PI_COMMS_BIN = fakeComms;
  try {
    await execCli(
      ['prepare', 'sync-team', 'backend:backend-engineer', 'designer:product-designer', 'devops:devops-engineer', `--cwd=${ws}`, '--json'],
      home,
    );
    await execCli(
      ['bind', 'sync-team', `backend=${uMine}`, `designer=${uForeign}`, `devops=${uMissing}`, `--cwd=${ws}`, '--json'],
      home,
    );
    await execCli(['memory', 'loose-end', 'Follow up on rollout alert', `--cwd=${ws}`, '--json'], home);

    const statusJson = JSON.parse(
      (await execCli(['status', 'sync-team', `--caller-id=${selfId}`, `--cwd=${ws}`, '--json'], home)).stdout,
    );
    const adminJson = JSON.parse(
      (await execCli(['admin', 'squads', `--caller-id=${selfId}`, `--cwd=${ws}`, '--json'], home)).stdout,
    );
    const adminSquad = adminJson.squads.find((s) => s.name === 'sync-team');

    assert.equal(statusJson.workSummary, adminSquad.workSummary);
    assert.equal(statusJson.windowSummary, adminSquad.windowSummary);
    assert.equal(statusJson.squad.seats.find((s) => s.role === 'backend').liveState, 'online_mine');
    assert.equal(statusJson.squad.seats.find((s) => s.role === 'backend').busy, true);
    assert.equal(statusJson.squad.seats.find((s) => s.role === 'designer').liveState, 'online_other');
    assert.equal(statusJson.squad.seats.find((s) => s.role === 'devops').liveState, 'missing');

    const adminCard = (await execCli(['admin', 'squads', `--caller-id=${selfId}`, `--cwd=${ws}`], home)).stdout;
    assert.match(adminCard, /Memory:.*1 open loose end/);
    assert.match(adminCard, /Windows:/);
    assert.match(adminCard, /Working/);
    assert.match(adminCard, /By OtherBoss/);
    assert.match(adminCard, /Missing/);
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2a review regressions: unscoped finish, managed-offline disconnected, immutable archive, area inheritance, memory IDs & plan retries', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const uLive = 'f1111111-1111-4111-8111-111111111111';
  const uDisc = 'f2222222-2222-4222-8222-222222222222';
  const uSaved = 'f3333333-3333-4333-8333-333333333333';

  // Mimic real pi-comms v0.6.1 output when --caller-id is omitted (ownership:"other", no busy field, managed:true on offline = disconnected)
  const fakeComms = path.join(root, 'fake-pi-comms-v061');
  fs.writeFileSync(
    fakeComms,
    `#!/usr/bin/env node
console.log(JSON.stringify({
  ok: true,
  brokerOnline: true,
  peers: [
    { id: ${JSON.stringify(uLive)}, name: 'reg.backend', runtime: 'pi', status: 'online', managed: true, ownership: 'other', ownerId: '00000000-0000-4000-8000-000000000001', ownerName: 'Main' },
    { id: ${JSON.stringify(uDisc)}, name: 'reg.designer', runtime: 'pi', status: 'offline', managed: true, ownership: 'other' },
    { id: ${JSON.stringify(uSaved)}, name: 'reg.devops', runtime: 'pi', status: 'offline', managed: false, ownership: 'other' },
  ],
  leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
}));
`,
    'utf8',
  );
  fs.chmodSync(fakeComms, 0o755);

  const prevCommsBin = process.env.PI_COMMS_BIN;
  const prevHome = process.env.PI_SQUADS_HOME;
  process.env.PI_COMMS_BIN = fakeComms;
  process.env.PI_SQUADS_HOME = home;
  try {
    await execCli(
      ['prepare', 'reg', 'backend:backend-engineer', 'designer:product-designer', 'devops:devops-engineer', '--area=billing', `--cwd=${ws}`, '--json'],
      home,
    );
    await execCli(['bind', 'reg', `backend=${uLive}`, `designer=${uDisc}`, `devops=${uSaved}`, `--cwd=${ws}`, '--json'], home);

    // 1. Checkpoint without --area inherits squad.area ('billing') and stores openQuestions for post-checkpoint add
    const cp = JSON.parse(
      (
        await execCli(
          ['checkpoint', 'reg', '--summary=Midway', '--question=Check tax rounding?', '--loose-end=Verify invoice PDF', `--cwd=${ws}`, '--json'],
          home,
        )
      ).stdout,
    );
    assert.equal(cp.checkpoint.looseEnds[0].area, 'billing');

    const added = JSON.parse((await execCli(['add', 'reg', 'security-reviewer', '--role=qa', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.match(added.spawnSpec.kickoffText, /Frozen Role Brief/);
    assert.match(added.spawnSpec.kickoffText, /Personal Notebook/);
    assert.match(added.spawnSpec.kickoffText, /Check tax rounding\?/);

    // 2. Partial park --plan retry skips already-parked seats (using --no-live since fakeComms keeps uLive permanently online for step 3)
    await execCli(['receipts', 'reg', '--op=park', 'backend=closed', 'designer=failed', `--cwd=${ws}`, '--json'], home);
    const parkRetry = JSON.parse((await execCli(['park', 'reg', '--plan', '--no-live', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.ok(!parkRetry.seatsToStop.some((s) => s.role === 'backend'), 'already-parked seat must not repeat in park --plan');
    assert.ok(parkRetry.seatsToStop.some((s) => s.role === 'designer'), 'failed seat must remain in park --plan');

    // 3. Unscoped finish (no --caller-id) STILL stops online_open (backend) AND managed-offline disconnected (designer), skipping only saved_offline (devops)
    const fin = JSON.parse(
      (await execCli(['finish', 'reg', '--outcome=met', '--summary=Done', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(fin.squad.status, 'closeout_incomplete');
    assert.deepEqual(
      fin.seatsToStop.map((s) => s.role).sort(),
      ['backend', 'designer'],
      'online_open and managed-offline disconnected seats must both be stopped',
    );

    // Complete finish -> finished archive is immutable against late finish-confirm failure & log append
    const confDone = JSON.parse(
      (await execCli(['finish-confirm', 'reg', 'backend=closed', 'designer=closed', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(confDone.squad.status, 'finished');
    const lateFail = JSON.parse(
      (await execCli(['finish-confirm', 'reg', 'backend=failed', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(lateFail.alreadyFinished, true);
    assert.equal(lateFail.squad.status, 'finished');
    const badLog = await execCli(['log', 'reg', '--text=late note', `--cwd=${ws}`, '--json'], home);
    assert.equal(badLog.code, 1);

    // 4. Closed seats render as Closed (not Status unknown) in admin squads
    const adminCard = (await execCli(['admin', 'squads', `--cwd=${ws}`], home)).stdout;
    assert.match(adminCard, /✓ Closed/);
    assert.doesNotMatch(adminCard, /\? Status unknown/);

    // 5. Memory permanent IDs, terminal immutability, and guarded lesson replacement
    const explicit = recordLooseEnds({
      cwd: ws,
      items: [{ id: 'LE-005', text: 'Explicit ID item', area: 'billing' }],
      source: { type: 'direct' },
    });
    assert.equal(explicit.recorded[0].id, 'LE-005');
    const autoNext = recordLooseEnds({
      cwd: ws,
      items: [{ text: 'Auto next item', area: 'billing' }],
      source: { type: 'direct' },
    });
    assert.equal(autoNext.recorded[0].id, 'LE-006', 'auto ID must never collide with higher explicit ID');

    // Terminal done -> dropped stays done unchanged
    await execCli(['memory', 'resolve', 'LE-005', '--status=done', '--note=Original done note', `--cwd=${ws}`, '--json'], home);
    const secondResolve = JSON.parse(
      (await execCli(['memory', 'resolve', 'LE-005', '--status=dropped', '--note=Overwrite attempt', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(secondResolve.alreadyClosed, true);
    assert.equal(secondResolve.looseEnd.status, 'done');
    assert.equal(secondResolve.looseEnd.resolutionNote, 'Original done note');

    // Replacing a superseded lesson with different text fails instead of spawning duplicate active successors
    const ls = JSON.parse((await execCli(['memory', 'lesson', 'Rule v1', '--area=billing', `--cwd=${ws}`, '--json'], home)).stdout);
    const rep1 = JSON.parse(
      (await execCli(['memory', 'replace-lesson', ls.recorded[0].id, 'Rule v2', '--area=billing', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(rep1.ok, true);
    const rep2Bad = await execCli(['memory', 'replace-lesson', ls.recorded[0].id, 'Rule v3', '--area=billing', `--cwd=${ws}`, '--json'], home);
    assert.equal(rep2Bad.code, 1);
    assert.match(rep2Bad.stdout, /already superseded/i);
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    if (prevHome === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2a council blockers: missing/foreign stay incomplete, crash-safe memory replay, live regroup wake, charter parity, unborn git, LE-ID carry', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const unbornRepo = path.join(root, 'unborn-git');
  fs.mkdirSync(unbornRepo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: unbornRepo, stdio: 'pipe' });

  const uMissing = 'a1111111-1111-4111-8111-111111111111';
  const uOffline = 'a2222222-2222-4222-8222-222222222222';
  const fakeComms = path.join(root, 'fake-pi-comms-council');
  fs.writeFileSync(
    fakeComms,
    `#!/usr/bin/env node
console.log(JSON.stringify({
  ok: true,
  brokerOnline: true,
  peers: [
    { id: ${JSON.stringify(uOffline)}, name: 'c1.designer', runtime: 'pi', status: 'offline', managed: false },
  ],
  leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 },
}));
`,
    'utf8',
  );
  fs.chmodSync(fakeComms, 0o755);

  const prevCommsBin = process.env.PI_COMMS_BIN;
  const prevHome = process.env.PI_SQUADS_HOME;
  process.env.PI_COMMS_BIN = fakeComms;
  process.env.PI_SQUADS_HOME = home;
  try {
    // 1. Unborn Git repo detected as Git (commit: null, never falsely "clean working tree" if dirty is null)
    const prepUnborn = JSON.parse((await execCli(['prepare', 'u1', 'backend:backend-engineer', `--cwd=${unbornRepo}`, '--json'], home)).stdout);
    const cpUnborn = JSON.parse((await execCli(['checkpoint', 'u1', '--summary=Initial check', `--cwd=${unbornRepo}`, '--json'], home)).stdout);
    assert.equal(cpUnborn.checkpoint.checkoutEvidence.isGit, true);
    assert.equal(cpUnborn.checkpoint.checkoutEvidence.commit, null);
    assert.match(fs.readFileSync(cpUnborn.checkpoint.filePath, 'utf8'), /main@unborn/);
    assert.ok(prepUnborn.ok);

    // 2. Live-reconciled regroup wakes a manually closed seat even if saved seat.state is still 'active'
    await execCli(['prepare', 'c1', 'backend:backend-engineer', 'designer:product-designer', '--goal=Old goal', `--cwd=${ws}`, '--json'], home);
    await execCli(['bind', 'c1', `backend=${uMissing}`, `designer=${uOffline}`, `--cwd=${ws}`, '--json'], home);
    const regPlan = JSON.parse((await execCli(['regroup', 'c1', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.ok(regPlan.seatsToWake.some((s) => s.role === 'designer'), 'manually closed saved_offline seat must appear in regroup seatsToWake');

    // 3. CHARTER.md goal edit reflects identically in CLI status AND admin squads (with Work: line rendered)
    const stBefore = JSON.parse((await execCli(['status', 'c1', `--cwd=${ws}`, '--json'], home)).stdout);
    const charterRaw = fs.readFileSync(stBefore.squad.charter, 'utf8').replace('Old goal', 'New charter scope');
    fs.writeFileSync(stBefore.squad.charter, charterRaw, 'utf8');
    const stAfter = JSON.parse((await execCli(['status', 'c1', `--cwd=${ws}`, '--json'], home)).stdout);
    const admAfter = JSON.parse((await execCli(['admin', 'squads', `--cwd=${ws}`, '--json'], home)).stdout);
    const admCard = (await execCli(['admin', 'squads', `--cwd=${ws}`], home)).stdout;
    assert.equal(stAfter.workSummary, 'Goal: New charter scope');
    assert.equal(admAfter.squads.find((s) => s.name === 'c1').workSummary, 'Goal: New charter scope');
    assert.match(admCard, /New charter scope/);

    // 4. Carrying Checkpoint loose end ID forward ("LE-001: reworded") updates LE-001 without duplicating!
    const cp1 = JSON.parse(
      (await execCli(['checkpoint', 'c1', '--summary=Mid', '--loose-end=Original follow-up', `--cwd=${ws}`, '--json'], home)).stdout,
    );
    assert.equal(cp1.checkpoint.looseEnds[0].id, 'LE-001');

    // 5. Missing broker row keeps Finish in closeout_incomplete (NEVER falsely archived!), default outcome is 'unverified'
    const fin = JSON.parse(
      (
        await execCli(
          [
            'finish',
            'c1',
            '--summary=Wrapped up',
            '--loose-end=LE-001: Reworded follow-up at finish',
            '--lesson=Always check broker inventory',
            `--cwd=${ws}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(fin.closeout.workOutcome, 'unverified');
    assert.equal(fin.squad.status, 'closeout_incomplete');
    assert.equal(fin.unresolvedDispositions.length, 1);
    assert.equal(fin.unresolvedDispositions[0].disposition, 'missing_unverified');
    assert.equal(fin.closeout.looseEndIds.length, 1);
    assert.equal(fin.closeout.looseEndIds[0], 'LE-001');
    assert.equal(fin.closeout.lessonIds.length, 1);

    // 6. Simulate crash before memorySynced flipped true -> BOTH finish-confirm AND finish recover memory before archiving!
    const manifestPath = path.join(fin.squad.squadDir, 'squad.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.closeout.memorySynced = false;
    manifest.closeout.pendingLooseEnds.push({ text: 'Recovered during finish-confirm', area: 'general' });
    manifest.closeout.approvedLessons = [];
    manifest.closeout.lessonIds = [];
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // Preview surfaces unsynced memory warning
    const retryPrev = JSON.parse((await execCli(['finish', 'c1', '--preview', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.equal(retryPrev.memorySynced, false);
    assert.ok(retryPrev.warnings.some((w) => /unsynced project memory/i.test(w)));

    // Confirm missing seat directly via finish-confirm -> recovers unsynced memory BEFORE completing archive!
    const done = JSON.parse((await execCli(['finish-confirm', 'c1', 'backend=already_closed', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.equal(done.complete, true);
    assert.equal(done.squad.status, 'finished');
    assert.equal(done.closeout.memorySynced, true);
    assert.equal(done.closeout.lessonIds.length, 1, 'finish-confirm recovery must preserve existing lesson IDs');
    const mem = JSON.parse((await execCli(['memory', 'show', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.equal(mem.totalOpenLooseEnds, 2);
    assert.equal(mem.looseEnds.find((l) => l.id === 'LE-001').text, 'Reworded follow-up at finish');
    assert.ok(mem.looseEnds.some((l) => l.text === 'Recovered during finish-confirm'));

    // 7. Retiring seat cannot be rebound before stop receipt; stale retire receipt cannot retire a live replacement
    const uRetA = 'b1111111-1111-4111-8111-111111111111';
    const uRetB = 'b2222222-2222-4222-8222-222222222222';
    await execCli(['prepare', 'c2', 'backend:backend-engineer', `--cwd=${ws}`, '--json'], home);
    await execCli(['bind', 'c2', `backend=${uRetA}`, `--cwd=${ws}`, '--json'], home);
    const c2Ret1 = JSON.parse((await execCli(['retire', 'c2', '--role=backend', '--no-live', `--cwd=${ws}`, '--json'], home)).stdout);
    const op1 = c2Ret1.stopTarget.retireOpId;
    assert.ok(op1);
    const blockedRebind = await execCli(['bind', 'c2', `backend=${uRetB}`, `--cwd=${ws}`, '--json'], home);
    assert.equal(blockedRebind.code, 1, 'cannot overwrite retiring seat binding before stop receipt');
    assert.match(blockedRebind.stdout, /currently retiring/i);
    const blockedRegroupOnRetiring = await execCli(['receipts', 'c2', '--op=regroup', `backend@${uRetA}=online`, `--cwd=${ws}`, '--json'], home);
    assert.equal(blockedRegroupOnRetiring.code, 1, 'regroup receipt must not flip a retiring seat back to active');
    const emptyRoleReceipt = await execCli(['receipts', 'c2', '--op=retire', `@${uRetA}#${op1}=closed`, `--cwd=${ws}`, '--json'], home);
    assert.equal(emptyRoleReceipt.code, 1, 'empty role before @ must be rejected');
    const unpinnedRetire = await execCli(['receipts', 'c2', '--op=retire', 'backend=closed', `--cwd=${ws}`, '--json'], home);
    assert.equal(unpinnedRetire.code, 1, 'retire receipt must pin exact peer UUID');
    const badUuidReceipt = await execCli(['receipts', 'c2', '--op=retire', `backend@${uRetB}#${op1}=closed`, `--cwd=${ws}`, '--json'], home);
    assert.equal(badUuidReceipt.code, 1, 'mismatched UUID receipt must fail');
    const goodUuidReceipt = await execCli(['receipts', 'c2', '--op=retire', `backend@${uRetA}#${op1}=closed`, `--cwd=${ws}`, '--json'], home);
    assert.equal(goodUuidReceipt.code, 0);
    // Rebind SAME session uRetA, start second retire (op2), and prove replaying op1 fails!
    await execCli(['bind', 'c2', `backend=${uRetA}`, `--cwd=${ws}`, '--json'], home);
    const c2Ret2 = JSON.parse((await execCli(['retire', 'c2', '--role=backend', '--no-live', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.notEqual(c2Ret2.stopTarget.retireOpId, op1);
    const staleOpReplay = await execCli(['receipts', 'c2', '--op=retire', `backend@${uRetA}#${op1}=closed`, `--cwd=${ws}`, '--json'], home);
    assert.equal(staleOpReplay.code, 1, 'replaying previous retire op token must never close a newer retirement');
    assert.equal((await execCli(['receipts', 'c2', '--op=retire', `backend@${uRetA}#${c2Ret2.stopTarget.retireOpId}=closed`, `--cwd=${ws}`, '--json'], home)).code, 0);
    await execCli(['bind', 'c2', `backend=${uRetB}`, `--cwd=${ws}`, '--json'], home);
    const staleRetireReceipt = await execCli(['receipts', 'c2', '--op=retire', `backend@${uRetA}#${op1}=closed`, `--cwd=${ws}`, '--json'], home);
    assert.equal(staleRetireReceipt.code, 1, 'stale retire receipt must never retire live replacement seat');
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    if (prevHome === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('v0.2b: House Playbook, 4-block frozen brief, partial worktree Project Overrides, empty replace, and copied on-demand guides', async () => {
  const { root, home } = makeTempEnv();
  const mainRepo = path.join(root, 'w2-main');
  const wtRepo = path.join(root, 'w2-wt');
  fs.mkdirSync(mainRepo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: mainRepo, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepo, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: mainRepo, stdio: 'pipe' });
  fs.writeFileSync(path.join(mainRepo, 'index.js'), 'export const x = 1;\n', 'utf8');
  execFileSync('git', ['add', 'index.js'], { cwd: mainRepo, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'pipe' });
  execFileSync('git', ['worktree', 'add', '-b', 'feat-w2', wtRepo], { cwd: mainRepo, stdio: 'pipe' });

  try {
    // 1. Configure House Playbook (MUST Rules + House Defaults)
    const pbRes = JSON.parse(
      (
        await execCli(
          [
            'playbook',
            'set',
            '--must=Never push production secrets',
            '--default=Prefer small reversible diffs',
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(pbRes.ok, true);
    assert.equal(pbRes.playbook.mustRules.length, 1);
    assert.equal(pbRes.playbook.houseDefaults.length, 1);

    // 2. Create a global deeper guide and link it via structured partial Project Override (plus add quality, clear limits with empty replace!)
    const guidesDir = path.join(home, 'guides');
    fs.mkdirSync(guidesDir, { recursive: true });
    const guideFile = path.join(guidesDir, 'api-checklist.md');
    fs.writeFileSync(guideFile, '# API Checklist v1\n- Check idempotency keys.\n', 'utf8');

    const badOv = await execCli(
      ['override-expert', 'backend-engineer', '--section=unknownKey', '--action=add', '--item=nope', `--cwd=${mainRepo}`, '--json'],
      home,
    );
    assert.equal(badOv.code, 1);
    assert.match(badOv.stdout, /Unknown section key/i);

    await execCli(
      [
        'override-expert',
        'backend-engineer',
        '--section=quality',
        '--action=add',
        '--item=Prefer PostgreSQL migrations with rollback scripts',
        `--cwd=${mainRepo}`,
        '--json',
      ],
      home,
    );
    await execCli(
      ['override-expert', 'backend-engineer', '--section=limits', '--action=replace', `--cwd=${mainRepo}`, '--json'],
      home,
    );
    await execCli(
      [
        'override-expert',
        'backend-engineer',
        '--section=guides',
        '--action=add',
        '--item=When designing APIs -> api-checklist',
        '--runtime=agy',
        '--model=gemini-4-neon',
        `--cwd=${mainRepo}`,
        '--json',
      ],
      home,
    );

    // 3. Prepare in LINKED WORKTREE wtRepo -> inherits Project Override, detects MUST conflict, drops incompatible model on runtime switch, copies guide!
    const prep = JSON.parse(
      (
        await execCli(
          [
            'prepare',
            'api-revamp',
            'backend:backend-engineer',
            '--goal=Push production secrets to test endpoint',
            '--done-when=Tests green',
            '--out-of-bounds=Do not edit billing tables',
            '--runtime=backend=pi',
            `--cwd=${wtRepo}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(prep.ok, true);
    assert.equal(prep.playbookConflicts.length, 1, 'conflicting mission goal must surface House MUST rule conflict');
    assert.equal(prep.modelCompatibilityNotes.length, 1, 'switching agy -> pi must drop incompatible inherited agy model');
    assert.equal(prep.spawnSpecs[0].model, undefined);

    // Verify exact 4-block frozen brief order + empty replace cleared inherited Limits + added Quality kept + guide pointer (not inline)
    const brief = fs.readFileSync(prep.spawnSpecs[0].frozenBriefPath, 'utf8');
    const idxMust = brief.indexOf('## 1. House MUST Rules');
    const idxMission = brief.indexOf("## Today's Mission Brief");
    const idxSpec = brief.indexOf('## Specialist Operating Contract');
    const idxDefaults = brief.indexOf('## House Defaults');
    assert.ok(idxMust !== -1 && idxMission > idxMust && idxSpec > idxMission && idxDefaults > idxSpec, 'frozen brief must preserve exact 4-block order');
    assert.match(brief, /Prefer PostgreSQL migrations with rollback scripts/);
    assert.doesNotMatch(brief, /## Limits & Escalate When/, 'empty replace must remove inherited Limits section completely');
    assert.doesNotMatch(brief, /API Checklist v1/, 'on-demand deeper guide must NOT be preloaded inline');

    // Verify copied guide snapshot is per-seat and isolated from later global guide edits AND later addSeat calls!
    const copiedGuide = prep.copiedGuidesByRole.backend[0].copiedPath;
    assert.equal(fs.existsSync(copiedGuide), true);
    assert.ok(copiedGuide.includes(path.join('guides', 'backend', 'api-checklist.md')));
    assert.ok(brief.includes(copiedGuide));
    fs.writeFileSync(guideFile, '# API Checklist v2 — MUTATED\n', 'utf8');
    const addedSecond = JSON.parse(
      (await execCli(['add', 'api-revamp', 'backend-engineer', '--role=backend-2', `--cwd=${wtRepo}`, '--json'], home)).stdout,
    );
    assert.match(fs.readFileSync(copiedGuide, 'utf8'), /API Checklist v1/, 'adding a later seat must never overwrite earlier seat frozen guide');
    assert.match(fs.readFileSync(addedSecond.copiedGuides[0].copiedPath, 'utf8'), /API Checklist v2/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v0.2b: selection index, field tip cap, retired fallback suppression, custom Team Presets & expanded doctor checks', async () => {
  const { root, home, wsA: ws } = makeTempEnv();
  const prevCommsBin = process.env.PI_COMMS_BIN;
  const prevHome = process.env.HOME;

  const commsPkgDir = path.join(root, 'comms-pkg');
  fs.mkdirSync(path.join(commsPkgDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(commsPkgDir, 'package.json'), JSON.stringify({ name: 'pi-comms', version: '0.6.1' }));
  const commsBin = path.join(commsPkgDir, 'bin', 'pi-comms');
  fs.writeFileSync(
    commsBin,
    `#!/usr/bin/env node
console.log(JSON.stringify({ ok: true, brokerOnline: true, peers: [], leftoverSummary: { orphanedLiveCount: 0, staleDeadCount: 0, brokenLinkCount: 0 } }));
`,
    'utf8',
  );
  fs.chmodSync(commsBin, 0o755);

  try {
    process.env.HOME = root;
    process.env.PI_COMMS_BIN = commsBin;

    // 1. Progressive selection index returns ONLY compact { id, name, pickMe } without body
    const idxRes = JSON.parse((await execCli(['experts', '--index', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.equal(idxRes.ok, true);
    assert.equal(idxRes.experts.length, 6);
    const be = idxRes.experts.find((e) => e.id === 'backend-engineer');
    assert.deepEqual(Object.keys(be).sort(), ['id', 'name', 'pickMe']);
    assert.equal(be.name, 'Backend Engineer');
    assert.match(be.pickMe, /API contracts/i);

    // 2. Field tips cap at 5 PER SCOPE (5 project tips succeed; 6th hits cap without silent eviction!)
    for (let i = 1; i <= 5; i += 1) {
      const addRes = await execCli(['add-tip', 'backend-engineer', `Tip number ${i}`, `--cwd=${ws}`, '--json'], home);
      assert.equal(addRes.code, 0, addRes.stdout);
    }
    const overCap = await execCli(['add-tip', 'backend-engineer', 'Tip number 6 (over cap)', `--cwd=${ws}`, '--json'], home);
    assert.equal(overCap.code, 2);
    const overJson = JSON.parse(overCap.stdout);
    assert.equal(overJson.atCap, true);
    assert.equal(overJson.existingTips.length, 5);

    // Global tip & retire NEVER leak Project Overrides into ~/.pi-squads/experts/<id>.md!
    const globalTip = await execCli(['add-tip', 'backend-engineer', 'Global craft tip', '--scope=global', `--cwd=${ws}`, '--json'], home);
    assert.equal(globalTip.code, 0, globalTip.stdout);
    const globalFileRaw = fs.readFileSync(path.join(home, 'experts', 'backend-engineer.md'), 'utf8');
    assert.match(globalFileRaw, /Global craft tip/);
    assert.doesNotMatch(globalFileRaw, /Tip number 1/, 'project-scoped tips must never leak into global expert file');

    // Repeated override-expert --action add appends instead of overwriting, and switching runtime clears stale model!
    await execCli(['override-expert', 'devops-engineer', '--section=quality', '--action=add', '--item=Check A', '--runtime=agy', '--model=agy-model', `--cwd=${ws}`, '--json'], home);
    await execCli(['override-expert', 'devops-engineer', '--section=quality', '--action=add', '--item=Check B', '--runtime=pi', `--cwd=${ws}`, '--json'], home);
    const devopsExp = JSON.parse((await execCli(['expert', 'devops-engineer', `--cwd=${ws}`, '--json'], home)).stdout).expert;
    assert.ok(devopsExp.sections.quality.includes('Check A') && devopsExp.sections.quality.includes('Check B'), 'repeated add must append');
    assert.equal(devopsExp.runtime, 'pi');
    assert.equal(devopsExp.model, undefined, 'switching override runtime without new model must clear stale model');

    // Retiring a workspace-scoped expert actually retires it!
    await execCli(['create-expert', 'local-bot', '--title=Local Bot', '--runtime=pi', '--workspace', `--cwd=${ws}`, '--json'], home);
    await execCli(['retire-expert', 'local-bot', `--cwd=${ws}`, '--json'], home);
    const afterRetWs = JSON.parse((await execCli(['experts', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.ok(!afterRetWs.experts.some((e) => e.id === 'local-bot'), 'retiring a workspace-scoped expert must remove it from active list');

    // 3. Custom Team Preset stores pure seat IDs + honors --runtime/--model flags!
    const cf = JSON.parse(
      (
        await execCli(
          [
            'create-formation',
            'api-core',
            'backend:backend-engineer',
            'reviewer:security-reviewer',
            '--runtime=reviewer=agy',
            '--model=reviewer=gemini-4-neon',
            '--description=API + Sec',
            `--cwd=${ws}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(cf.ok, true);
    const presetRaw = JSON.parse(fs.readFileSync(cf.formation.filePath, 'utf8'));
    assert.equal(presetRaw.seats.length, 2);
    assert.equal(presetRaw.seats[0].body, undefined);
    assert.equal(presetRaw.seats[1].runtime, 'agy');
    assert.equal(presetRaw.seats[1].model, 'gemini-4-neon');

    // Launch-wide --runtime pi --model claude-sonnet + per-seat --runtime reviewer=agy drops claude-sonnet on reviewer!
    const crossModelDry = JSON.parse(
      (
        await execCli(
          [
            'prepare',
            'cross-check',
            'backend:backend-engineer',
            'reviewer:security-reviewer',
            '--runtime=pi',
            '--runtime=reviewer=agy',
            '--model=claude-sonnet',
            '--dry-run',
            `--cwd=${ws}`,
            '--json',
          ],
          home,
        )
      ).stdout,
    );
    assert.equal(crossModelDry.spawnSpecs.find((s) => s.role === 'backend').model, 'claude-sonnet');
    assert.equal(crossModelDry.spawnSpecs.find((s) => s.role === 'reviewer').model, undefined);
    assert.equal(crossModelDry.modelCompatibilityNotes.length, 1);

    // 4. Retire bundled specialist -> fallback suppressed, excluded from list, blocks launching preset!
    const ret = JSON.parse((await execCli(['retire-expert', 'security-reviewer', '--reason=Paused', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.equal(ret.expert.status, 'retired');

    const activeList = JSON.parse((await execCli(['experts', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.ok(!activeList.experts.some((e) => e.id === 'security-reviewer'), 'retired bundled starter must not fall back into active list');

    const blockedLaunch = await execCli(['prepare', 'sec-team', '--formation=api-core', `--cwd=${ws}`, '--json'], home);
    assert.equal(blockedLaunch.code, 1);
    assert.match(JSON.parse(blockedLaunch.stdout).error.message, /retired specialist "security-reviewer"/i);

    // 5. Expanded doctor catches retired preset refs, malformed overrides, and oversized recipes!
    const ovDir = path.join(home, 'projects', resolveProjectIdentity(ws, { PI_SQUADS_HOME: home }).projectKey, 'overrides');
    fs.mkdirSync(ovDir, { recursive: true });
    fs.writeFileSync(
      path.join(ovDir, 'frontend-engineer.json'),
      JSON.stringify({ expert: 'frontend-engineer', sections: { badSection: { action: 'add', items: ['x'] } } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(home, 'experts', 'huge-expert.md'),
      `---\nid: huge-expert\ntitle: Huge\nruntime: pi\n---\n${'A'.repeat(6500)}\n`,
      'utf8',
    );

    const docRes = await execCli(['doctor', `--cwd=${ws}`, '--json'], home);
    assert.equal(docRes.code, 1);
    const doc = JSON.parse(docRes.stdout);
    assert.equal(doc.ready, false);
    assert.equal(doc.catalogHealth.ok, false);
    assert.ok(doc.catalogHealth.issues.some((i) => /unknown section key "badSection"/i.test(i)));
    assert.ok(doc.catalogHealth.warnings.some((w) => /oversized/i.test(w)));
    assert.ok(doc.catalogHealth.warnings.some((w) => /retired specialist "security-reviewer"/i.test(w)));

    // Restore retired specialist -> preset launches cleanly again!
    await execCli(['restore-expert', 'security-reviewer', `--cwd=${ws}`, '--json'], home);
    const goodLaunch = JSON.parse((await execCli(['prepare', 'sec-team', '--formation=api-core', `--cwd=${ws}`, '--json'], home)).stdout);
    assert.equal(goodLaunch.ok, true);
    assert.equal(goodLaunch.spawnSpecs.length, 2);
  } finally {
    if (prevCommsBin === undefined) delete process.env.PI_COMMS_BIN;
    else process.env.PI_COMMS_BIN = prevCommsBin;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
