import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runCli } from '../src/cli.mjs';
import { listExperts, parseFrontmatter, resolveExpert } from '../src/experts.mjs';
import { listFormations, resolveFormation } from '../src/formations.mjs';
import { canonicalizeWorkspace, getWorkspaceDir } from '../src/paths.mjs';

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

test('bundled experts and formations resolve with overrides and non-matching filenames', () => {
  const { root, home, wsA } = makeTempEnv();
  const prev = process.env.PI_SQUADS_HOME;
  process.env.PI_SQUADS_HOME = home;
  try {
    const bundled = listExperts(wsA);
    assert.ok(bundled.some((e) => e.id === 'backend-engineer' && e.source === 'bundled'));

    const formations = listFormations(wsA);
    assert.ok(formations.some((f) => f.name === 'backend-ship'));

    // Global override beats bundled, and non-matching filename still resolves by frontmatter id
    const globalExperts = path.join(home, 'experts');
    fs.mkdirSync(globalExperts, { recursive: true });
    fs.writeFileSync(
      path.join(globalExperts, 'backend-engineer.md'),
      '---\nid: backend-engineer\ntitle: Global Backend\nruntime: pi\n---\nGlobal contract.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(globalExperts, 'custom-filename.md'),
      '---\nid: growth-analyst\ntitle: Growth Analyst\nruntime: pi\n---\nAnalyze funnels.\n',
      'utf8'
    );
    assert.equal(resolveExpert(wsA, 'backend-engineer').source, 'global');
    assert.equal(resolveExpert(wsA, 'growth-analyst').title, 'Growth Analyst');

    // Non-matching formation filename resolves by JSON name
    const globalFormations = path.join(home, 'formations');
    fs.mkdirSync(globalFormations, { recursive: true });
    fs.writeFileSync(
      path.join(globalFormations, 'my-file.json'),
      JSON.stringify({ name: 'custom-team', seats: [{ role: 'lead', expert: 'backend-engineer' }] }),
      'utf8'
    );
    assert.equal(resolveFormation(wsA, 'custom-team').seats[0].role, 'lead');

    // Workspace override beats global
    const wsExperts = path.join(getWorkspaceDir(wsA), 'experts');
    fs.mkdirSync(wsExperts, { recursive: true });
    fs.writeFileSync(
      path.join(wsExperts, 'backend-engineer.md'),
      '---\nid: backend-engineer\ntitle: Repo-A Backend\nruntime: agy\n---\nRepo-A contract.\n',
      'utf8'
    );
    const resolved = resolveExpert(wsA, 'backend-engineer');
    assert.equal(resolved.source, 'workspace');
    assert.equal(resolved.runtime, 'agy');
  } finally {
    if (prev === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('full lifecycle: prepare -> bind -> park (idempotent) -> regroup -> add/retire (syncs CHARTER) -> log', async () => {
  const { root, home, wsA, wsB } = makeTempEnv();
  try {
    // 1. Prepare squad in wsA using --flag=value syntax and expert-id runtime override
    const prep = await execCli(
      [
        'prepare',
        'checkout',
        'backend-engineer',
        'product-designer',
        '--goal=Redesign checkout flow',
        '--runtime=product-designer=pi',
        `--cwd=${wsA}`,
        '--json',
      ],
      home
    );
    assert.equal(prep.code, 0, prep.stderr || prep.stdout);
    const prepData = JSON.parse(prep.stdout);
    assert.equal(prepData.ok, true);
    assert.equal(prepData.squad.workspace, canonicalizeWorkspace(wsA));
    assert.equal(prepData.spawnSpecs[0].peerName, 'checkout.backend');
    assert.equal(prepData.spawnSpecs[1].runtime, 'pi');

    // Working folder stays 100% spotless
    assert.deepEqual(fs.readdirSync(wsA), []);

    // 2. Squad names "experts" and "formations" do NOT collide with workspace override dirs
    const expSquad = await execCli(['prepare', 'experts', 'backend-engineer', `--cwd=${wsB}`, '--json'], home);
    const formSquad = await execCli(['prepare', 'formations', 'backend-engineer', `--cwd=${wsB}`, '--json'], home);
    assert.equal(expSquad.code, 0, expSquad.stdout);
    assert.equal(formSquad.code, 0, formSquad.stdout);
    const listB = JSON.parse((await execCli(['list', `--cwd=${wsB}`, '--json'], home)).stdout);
    assert.deepEqual(listB.squads.map((s) => s.name), ['experts', 'formations']);

    // 3. Bind both seats in wsA with exact UUIDs
    const peer1 = '11111111-1111-4111-8111-111111111111';
    const peer2 = '22222222-2222-4222-8222-222222222222';
    assert.equal((await execCli(['bind', 'checkout', '--role=backend', `--peer-id=${peer1}`, `--cwd=${wsA}`, '--json'], home)).code, 0);
    assert.equal((await execCli(['bind', 'checkout', '--role=product-designer', `--peer-id=${peer2}`, `--cwd=${wsA}`, '--json'], home)).code, 0);

    // 4. Park transitions seats to parked and is idempotent on repeat
    const park1 = JSON.parse((await execCli(['park', 'checkout', '--note=API audit done', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(park1.squad.status, 'parked');
    assert.equal(park1.alreadyParked, false);
    assert.deepEqual(park1.seatsToStop.map((s) => s.peerId), [peer1, peer2]);
    assert.equal(park1.squad.seats.every((s) => s.state === 'parked'), true);

    const listAfterPark = JSON.parse((await execCli(['list', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(listAfterPark.squads[0].activeSeats, 0);
    assert.equal(listAfterPark.squads[0].parkedSeats, 2);

    const park2 = JSON.parse((await execCli(['park', 'checkout', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(park2.alreadyParked, true);
    assert.deepEqual(park2.seatsToStop, []);

    // 5. Regroup wakes parked seats and transitions them back to active
    const regrouped = JSON.parse(
      (await execCli(['regroup', 'checkout', '--focus=Build promo endpoint', `--cwd=${wsA}`, '--json'], home)).stdout
    );
    assert.equal(regrouped.squad.status, 'active');
    assert.equal(regrouped.seatsToWake.length, 2);
    assert.deepEqual(regrouped.pendingSeats, []);
    assert.ok(regrouped.seatsToWake[0].reminderText.includes('Build promo endpoint'));

    // 6. Add DevOps (using role:expert shorthand) and confirm CHARTER.md roster updates
    const added = JSON.parse(
      (await execCli(['add', 'checkout', 'ops:devops-engineer', '--runtime=pi', `--cwd=${wsA}`, '--json'], home)).stdout
    );
    assert.equal(added.seat.role, 'ops');
    let charterText = fs.readFileSync(prepData.squad.charter, 'utf8');
    assert.ok(charterText.includes('| `ops` |'));

    // Regroup reports pending seat alongside wakeable seats
    const regroupWithPending = JSON.parse((await execCli(['regroup', 'checkout', `--cwd=${wsA}`, '--json'], home)).stdout);
    assert.equal(regroupWithPending.pendingSeats.length, 1);
    assert.equal(regroupWithPending.pendingSeats[0].role, 'ops');

    // 7. Retire designer (updates CHARTER.md and is idempotent on repeat)
    const ret1 = JSON.parse(
      (await execCli(['retire', 'checkout', '--role=product-designer', '--reason=Done', `--cwd=${wsA}`, '--json'], home)).stdout
    );
    assert.equal(ret1.alreadyRetired, false);
    assert.equal(ret1.stopTarget.peerId, peer2);
    charterText = fs.readFileSync(prepData.squad.charter, 'utf8');
    assert.ok(charterText.includes('| `product-designer` | Product Designer (`product-designer`) | `pi` | `retired` |'));

    const ret2 = JSON.parse(
      (await execCli(['retire', 'checkout', '--role=product-designer', `--cwd=${wsA}`, '--json'], home)).stdout
    );
    assert.equal(ret2.alreadyRetired, true);
    assert.equal(ret2.stopTarget, null);

    // 8. Append-only log entry
    const logged = JSON.parse(
      (await execCli(['log', 'checkout', '--who=backend', '--text=Saved api-audit.md', `--cwd=${wsA}`, '--json'], home)).stdout
    );
    assert.ok(logged.entry.includes('[backend]'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('override validation rejects unknown keys and scoped flags on add; model values with "=" stay intact', async () => {
  const { root, home, wsA } = makeTempEnv();
  try {
    // Typo in --runtime key fails loudly instead of silently dropping
    const badRt = await execCli(
      ['prepare', 'alpha', 'backend-engineer', '--runtime', 'typo=agy', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(badRt.code, 1);
    assert.match(JSON.parse(badRt.stdout).error.message, /Unknown --runtime key "typo"/);

    // Model value containing "=" is preserved via indexOf('=')
    const okModel = await execCli(
      ['prepare', 'alpha', 'backend-engineer', '--model', 'backend=provider/foo=bar', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(okModel.code, 0, okModel.stdout);
    assert.equal(JSON.parse(okModel.stdout).spawnSpecs[0].model, 'provider/foo=bar');

    // Scoped --runtime key=val on add is rejected cleanly
    const badAdd = await execCli(
      ['add', 'alpha', 'devops-engineer', '--runtime', 'devops=agy', `--cwd=${wsA}`, '--json'],
      home
    );
    assert.equal(badAdd.code, 1);
    assert.match(JSON.parse(badAdd.stdout).error.message, /without "role="/);

    // Duplicate squad name and invalid slug fail cleanly
    const dup = await execCli(['prepare', 'alpha', 'backend-engineer', `--cwd=${wsA}`, '--json'], home);
    assert.equal(dup.code, 1);
    const badSlug = await execCli(['prepare', '../escape', 'backend-engineer', `--cwd=${wsA}`, '--json'], home);
    assert.equal(badSlug.code, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('install-agy produces a self-contained plugin whose bundled CLI runs standalone', async () => {
  const { root, home } = makeTempEnv();
  try {
    const pluginDest = path.join(root, 'installed-agy-plugin');
    const res = await execCli(['install-agy', `--target=${pluginDest}`, '--json'], home);
    assert.equal(res.code, 0, res.stdout);
    const data = JSON.parse(res.stdout);
    assert.ok(fs.existsSync(path.join(pluginDest, 'plugin.json')));
    assert.ok(fs.existsSync(path.join(pluginDest, 'skills', 'pi-squads', 'SKILL.md')));
    assert.ok(fs.existsSync(data.cliPath));

    // Execute the standalone copied CLI directly from the installed plugin dir
    const out = execFileSync(process.execPath, [data.cliPath, 'experts', '--json'], {
      env: { ...process.env, PI_SQUADS_HOME: home },
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.ok(parsed.experts.some((e) => e.id === 'backend-engineer'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
