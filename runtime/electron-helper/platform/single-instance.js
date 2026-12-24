'use strict';
/**
 * 跨宿主桌宠单实例锁：同一台机器只让一个 helper 建窗，后来者待命并在主实例退出后接管。
 *
 * 抢不到锁时不能直接退出，否则各宿主的守护重启会互相拉起，形成重启风暴。
 */
const fs = require('node:fs');
const path = require('node:path');

const HEARTBEAT_MS = 3_000;
const STALE_MS = 8_000;

/**
 * @param {number} pid
 * @returns {boolean}
 */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}

/**
 * @param {string} lockPath
 * @returns {{ pid: number, startedAtMs: number } | null}
 */
function readLock(lockPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const pid = Number(raw?.pid);
    const startedAtMs = Number(raw?.startedAtMs);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return { pid, startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : 0 };
  } catch {
    return null;
  }
}

/**
 * @param {string} lockPath
 * @param {number} nowMs
 * @returns {boolean}
 */
function lockIsStale(lockPath, nowMs) {
  const lock = readLock(lockPath);
  if (!lock) return true;
  if (!pidAlive(lock.pid)) return true;
  try {
    const mtimeMs = fs.statSync(lockPath).mtimeMs;
    return nowMs - mtimeMs > STALE_MS;
  } catch {
    return true;
  }
}

/**
 * @param {{ lockDir: string, pid?: number, nowMs?: () => number }} options
 */
function createSingleInstance(options) {
  const lockPath = path.join(options.lockDir, 'primary.lock');
  const pid = options.pid ?? process.pid;
  const nowMs = options.nowMs ?? Date.now;
  let heartbeat = null;
  let owned = false;

  function writeLock() {
    fs.mkdirSync(options.lockDir, { recursive: true });
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid, startedAtMs: nowMs() }));
    } finally {
      fs.closeSync(fd);
    }
    owned = true;
  }

  function tryAcquire() {
    if (process.env.DSH_TENSUU_PET_SINGLE_INSTANCE === '0') {
      owned = true;
      return 'primary';
    }
    try {
      writeLock();
      return 'primary';
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
    }
    if (!lockIsStale(lockPath, nowMs())) return 'standby';
    try {
      fs.renameSync(lockPath, `${lockPath}.${pid}.stale`);
    } catch {
      return 'standby';
    }
    try {
      writeLock();
      return 'primary';
    } catch {
      return 'standby';
    }
  }

  function startHeartbeat() {
    if (heartbeat || !owned) return;
    heartbeat = setInterval(() => {
      if (!owned) return;
      try {
        const now = new Date();
        fs.utimesSync(lockPath, now, now);
      } catch {
        /* 锁文件被挪走时由下次抢锁处理 */
      }
    }, HEARTBEAT_MS);
    heartbeat.unref?.();
  }

  function release() {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (!owned) return;
    owned = false;
    const lock = readLock(lockPath);
    if (lock?.pid === pid) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        /* 忽略 */
      }
    }
  }

  return { tryAcquire, startHeartbeat, release, lockPath };
}

module.exports = { createSingleInstance, lockIsStale, pidAlive };
