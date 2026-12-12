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

    // 8. Competing stale-lock reclaimers (including an orphaned dead-PID .reclaim mutex) serialize cleanly
    const env = { ...process.env, PI_SQUADS_HOME: home };
    const stalePrep = JSON.parse(
      (await execFileAsync(process.execPath, [BIN_PATH, 'prepare', 'stale-race', 'backend-engineer', 'devops-engineer', `--cwd=${wsA}`, '--json'], { env })).stdout
    );
    const lockPath = `${stalePrep.squad.squadDir}.lock`;
    const reclaimPath = `${lockPath}.reclaim`;
    const past = new Date(Date.now() - 20_000);
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'dead-token' }) + '\n', 'utf8');
    fs.writeFileSync(reclaimPath, JSON.stringify({ pid: 999998, token: 'dead-reclaim-token' }) + '\n', 'utf8');
    fs.utimesSync(lockPath, past, past);
    fs.utimesSync(reclaimPath, past, past);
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
    assert.equal(fs.existsSync(reclaimPath), false);

    // 9. An aged .reclaim owned by a LIVE pid is never evicted
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'dead-token-2' }) + '\n', 'utf8');
    fs.writeFileSync(reclaimPath, JSON.stringify({ pid: process.pid, token: 'live-reclaim-token' }) + '\n', 'utf8');
    fs.utimesSync(lockPath, past, past);
    fs.utimesSync(reclaimPath, past, past);
    // Use a short-lived child process; it must time out instead of deleting our live .reclaim
    const blocked = await execFileAsync(
      process.execPath,
      [BIN_PATH, 'log', 'stale-race', '--who=Main', '--text=should-wait', `--cwd=${wsA}`, '--json'],
      { env }
    ).catch((err) => err);
    assert.ok(blocked.code === 1, 'contender must not evict a live-PID .reclaim mutex');
    assert.equal(JSON.parse(fs.readFileSync(reclaimPath, 'utf8')).token, 'live-reclaim-token');
    fs.rmSync(reclaimPath, { force: true });
    fs.rmSync(lockPath, { force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
