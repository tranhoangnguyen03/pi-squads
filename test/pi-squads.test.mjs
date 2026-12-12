import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runCli } from '../src/cli.mjs';
import { listExperts, parseFrontmatter } from '../src/experts.mjs';
import { listFormations } from '../src/formations.mjs';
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

test('bundled experts and formations resolve with global and workspace override precedence', () => {
  const { root, home, wsA } = makeTempEnv();
  const prev = process.env.PI_SQUADS_HOME;
  process.env.PI_SQUADS_HOME = home;
  try {
    const bundled = listExperts(wsA);
    assert.ok(bundled.some((e) => e.id === 'backend-engineer' && e.source === 'bundled'));
    assert.ok(bundled.some((e) => e.id === 'product-designer' && e.source === 'bundled'));

    const formations = listFormations(wsA);
    assert.ok(formations.some((f) => f.name === 'backend-ship'));
    assert.ok(formations.some((f) => f.name === 'product-design'));

    // Global override beats bundled
    const globalExperts = path.join(home, 'experts');
    fs.mkdirSync(globalExperts, { recursive: true });
    fs.writeFileSync(
      path.join(globalExperts, 'backend-engineer.md'),
      '---\nid: backend-engineer\ntitle: Global Backend\nruntime: pi\n---\nGlobal contract.\n',
      'utf8'
    );
    let resolved = listExperts(wsA).find((e) => e.id === 'backend-engineer');
    assert.equal(resolved.source, 'global');
    assert.equal(resolved.title, 'Global Backend');

    // Workspace override beats global
    const wsExperts = path.join(getWorkspaceDir(wsA), 'experts');
    fs.mkdirSync(wsExperts, { recursive: true });
    fs.writeFileSync(
      path.join(wsExperts, 'backend-engineer.md'),
      '---\nid: backend-engineer\ntitle: Repo-A Backend\nruntime: agy\n---\nRepo-A contract.\n',
      'utf8'
    );
    resolved = listExperts(wsA).find((e) => e.id === 'backend-engineer');
    assert.equal(resolved.source, 'workspace');
    assert.equal(resolved.runtime, 'agy');
  } finally {
    if (prev === undefined) delete process.env.PI_SQUADS_HOME;
    else process.env.PI_SQUADS_HOME = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('full lifecycle: prepare -> bind -> status -> park -> regroup -> add -> retire -> log keeps working folders spotless', async () => {
  const { root, home, wsA, wsB } = makeTempEnv();
  try {
    // 1. Prepare squad in wsA
    const prep = await execCli(
      [
        'prepare',
        'checkout',
        'backend-engineer',
        'product-designer',
        '--goal',
        'Redesign checkout flow',
        '--runtime',
        'product-designer=pi',
        '--cwd',
        wsA,
        '--json',
      ],
      home
    );
    assert.equal(prep.code, 0, prep.stderr || prep.stdout);
    const prepData = JSON.parse(prep.stdout);
    assert.equal(prepData.ok, true);
    assert.equal(prepData.squad.name, 'checkout');
    assert.equal(prepData.squad.workspace, canonicalizeWorkspace(wsA));
    assert.equal(prepData.spawnSpecs.length, 2);
    assert.equal(prepData.spawnSpecs[0].peerName, 'checkout.backend');
    assert.equal(prepData.spawnSpecs[1].peerName, 'checkout.product-designer');
    assert.equal(prepData.spawnSpecs[1].runtime, 'pi');
    assert.ok(prepData.spawnSpecs[0].kickoffText.includes(prepData.squad.charter));

    // Working folder MUST stay 100% untouched (zero .squads/ clutter for Git or SharePoint!)
    assert.deepEqual(fs.readdirSync(wsA), []);
    assert.ok(fs.existsSync(prepData.squad.charter));
    assert.ok(fs.existsSync(prepData.squad.log));
    assert.ok(fs.existsSync(prepData.squad.artifactsDir));

    // 2. Same squad name in a DIFFERENT working folder (wsB) must NOT collide!
    const prepB = await execCli(
      ['prepare', 'checkout', '--formation', 'gtm-launch', '--cwd', wsB, '--json'],
      home
    );
    assert.equal(prepB.code, 0, prepB.stderr || prepB.stdout);
    const prepBData = JSON.parse(prepB.stdout);
    assert.notEqual(prepBData.squad.squadDir, prepData.squad.squadDir);
    assert.deepEqual(fs.readdirSync(wsB), []);

    // 3. Bind both seats in wsA with exact UUIDs
    const peer1 = '11111111-1111-4111-8111-111111111111';
    const peer2 = '22222222-2222-4222-8222-222222222222';
    const b1 = await execCli(
      ['bind', 'checkout', '--role', 'backend', '--peer-id', peer1, '--kickoff-msg-id', 'msg-1', '--cwd', wsA, '--json'],
      home
    );
    assert.equal(b1.code, 0);
    const b2 = await execCli(
      ['bind', 'checkout', '--role', 'product-designer', '--peer-id', peer2, '--cwd', wsA, '--json'],
      home
    );
    assert.equal(b2.code, 0);

    // 4. Status & workspace-scoped list vs --all
    const st = await execCli(['status', 'checkout', '--cwd', wsA, '--json'], home);
    assert.equal(st.code, 0);
    const stData = JSON.parse(st.stdout);
    assert.equal(stData.squad.status, 'active');
    assert.equal(stData.squad.seats[0].peerId, peer1);
    assert.equal(stData.filesExist.charter, true);

    const listA = JSON.parse((await execCli(['list', '--cwd', wsA, '--json'], home)).stdout);
    assert.equal(listA.squads.length, 1);
    const listAll = JSON.parse((await execCli(['list', '--all', '--cwd', wsA, '--json'], home)).stdout);
    assert.equal(listAll.squads.length, 2);

    // 5. Park returns exact active peer IDs to stop
    const parked = JSON.parse(
      (await execCli(['park', 'checkout', '--note', 'API audit done', '--cwd', wsA, '--json'], home)).stdout
    );
    assert.equal(parked.squad.status, 'parked');
    assert.deepEqual(
      parked.seatsToStop.map((s) => s.peerId),
      [peer1, peer2]
    );

    // 6. Regroup returns exact saved peer IDs + reminder pointers
    const regrouped = JSON.parse(
      (await execCli(['regroup', 'checkout', '--focus', 'Build promo endpoint', '--cwd', wsA, '--json'], home)).stdout
    );
    assert.equal(regrouped.squad.status, 'active');
    assert.equal(regrouped.seatsToWake.length, 2);
    assert.ok(regrouped.seatsToWake[0].reminderText.includes('Build promo endpoint'));
    assert.ok(regrouped.seatsToWake[0].reminderText.includes(prepData.squad.charter));

    // 7. Add DevOps & retire Designer
    const added = JSON.parse(
      (await execCli(['add', 'checkout', 'devops-engineer', '--cwd', wsA, '--json'], home)).stdout
    );
    assert.equal(added.seat.role, 'devops');
    assert.equal(added.spawnSpec.peerName, 'checkout.devops');
    assert.ok(fs.existsSync(added.seat.briefPath));

    const retired = JSON.parse(
      (
        await execCli(
          ['retire', 'checkout', '--role', 'product-designer', '--reason', 'Design phase done', '--cwd', wsA, '--json'],
          home
        )
      ).stdout
    );
    assert.equal(retired.seat.state, 'retired');
    assert.equal(retired.stopTarget.peerId, peer2);

    // 8. Append-only log entry
    const logged = JSON.parse(
      (await execCli(['log', 'checkout', '--who', 'backend', '--text', 'Saved api-audit.md', '--cwd', wsA, '--json'], home))
        .stdout
    );
    assert.ok(logged.entry.includes('[backend]'));
    const logContents = fs.readFileSync(prepData.squad.log, 'utf8');
    assert.ok(logContents.includes('API audit done'));
    assert.ok(logContents.includes('Saved api-audit.md'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepare rejects duplicate squad name in same workspace and invalid slugs', async () => {
  const { root, home, wsA } = makeTempEnv();
  try {
    const first = await execCli(['prepare', 'alpha', 'backend-engineer', '--cwd', wsA, '--json'], home);
    assert.equal(first.code, 0);

    const dup = await execCli(['prepare', 'alpha', 'backend-engineer', '--cwd', wsA, '--json'], home);
    assert.equal(dup.code, 1);
    assert.match(JSON.parse(dup.stdout).error.message, /already exists/);

    const bad = await execCli(['prepare', '../escape', 'backend-engineer', '--cwd', wsA, '--json'], home);
    assert.equal(bad.code, 1);
    assert.match(JSON.parse(bad.stdout).error.message, /Invalid squad name/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
