import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 5_000;

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLockOwner(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

function parseLockEpoch(fileName) {
  const match = /^lock\.(\d+)$/.exec(fileName);
  return match ? Number(match[1]) : null;
}

function listLockEpochs(lockDir) {
  if (!fs.existsSync(lockDir)) return [];
  const epochs = [];
  for (const entry of fs.readdirSync(lockDir)) {
    const epoch = parseLockEpoch(entry);
    if (epoch !== null) epochs.push(epoch);
  }
  return epochs.sort((a, b) => a - b);
}

export function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = `${filePath}.tmp.${suffix}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function withFileLock(lockDir, fn, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS } = {}) {
  fs.mkdirSync(lockDir, { recursive: true });
  const token = `${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  const deadline = Date.now() + waitMs;
  let myEpoch = null;
  let myLockPath = null;

  while (myEpoch === null) {
    const epochs = listLockEpochs(lockDir);
    const maxEpoch = epochs.length > 0 ? epochs[epochs.length - 1] : 0;

    let canAdvance = maxEpoch === 0;
    if (maxEpoch > 0) {
      const currentPath = path.join(lockDir, `lock.${maxEpoch}`);
      const owner = readLockOwner(currentPath);
      if (owner?.state === 'released') {
        canAdvance = true;
      } else if (owner?.state === 'held' && owner.pid) {
        canAdvance = !isPidAlive(owner.pid);
      } else {
        try {
          const stat = fs.statSync(currentPath);
          canAdvance = Date.now() - stat.mtimeMs > staleMs;
        } catch {
          canAdvance = true;
        }
      }
    }

    if (canAdvance) {
      const nextEpoch = maxEpoch + 1;
      const candidatePath = path.join(lockDir, `lock.${nextEpoch}`);
      const tmpPath = path.join(lockDir, `.cand-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
      let published = false;
      try {
        fs.writeFileSync(
          tmpPath,
          `${JSON.stringify({ state: 'held', epoch: nextEpoch, pid: process.pid, token })}\n`,
          'utf8'
        );
        try {
          fs.linkSync(tmpPath, candidatePath);
          published = true;
        } catch (err) {
          if (err?.code !== 'EEXIST') throw err;
        }
      } finally {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore
        }
      }

      if (published) {
        const afterEpochs = listLockEpochs(lockDir);
        const afterMax = afterEpochs.length > 0 ? afterEpochs[afterEpochs.length - 1] : nextEpoch;
        if (afterMax === nextEpoch) {
          myEpoch = nextEpoch;
          myLockPath = candidatePath;
          for (const oldEpoch of afterEpochs) {
            if (oldEpoch < nextEpoch) {
              try {
                fs.rmSync(path.join(lockDir, `lock.${oldEpoch}`), { force: true });
              } catch {
                // ignore
              }
            }
          }
          break;
        }
        try {
          fs.rmSync(candidatePath, { force: true });
        } catch {
          // ignore
        }
      }
    }

    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for lock (${lockDir}). Retry the command.`);
    }
    sleepSync(15);
  }

  try {
    return fn();
  } finally {
    try {
      const current = readLockOwner(myLockPath);
      if (current?.token === token) {
        writeJsonAtomic(myLockPath, { state: 'released', epoch: myEpoch, releasedAt: new Date().toISOString() });
      }
    } catch {
      // ignore
    }
  }
}
