import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BRIDGE_PREFIX } from '../../shared/constants.ts';
import type { HostLogger } from '../context.ts';
import { HelperChild } from './helper-child.ts';

const logger: HostLogger = {
  info() {},
  warn() {},
  error() {},
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeFakeHelper(dir: string, source: string): void {
  writeFileSync(join(dir, 'main.js'), source, 'utf8');
}

async function withHelper(
  source: string,
  run: (helper: HelperChild, exits: Array<{ code: number | null; signal: NodeJS.Signals | null }>) => Promise<void>,
): Promise<void> {
  const helperDir = mkdtempSync(join(tmpdir(), 'tensuu-helper-child-'));
  writeFakeHelper(helperDir, source);
  const exits: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
  const helper = new HelperChild({
    electronBin: process.execPath,
    helperDir,
    logger,
    handshakeTimeoutMs: 250,
    windowTimeoutMs: 250,
    handleRoute: async () => ({ status: 200, body: '{}' }),
    onUnexpectedExit: (code, signal) => {
      exits.push({ code, signal });
    },
  });
  try {
    await run(helper, exits);
  } finally {
    await helper.stop();
    rmSync(helperDir, { recursive: true, force: true });
  }
}

describe('HelperChild handshake timeout', () => {
  it('restarts when the helper never completes the bridge handshake', async () => {
    await withHelper('setInterval(() => {}, 1000);\n', async (helper, exits) => {
      await sleep(500);
      assert.equal(helper.isAlive(), false);
      assert.equal(exits.length, 1);
    });
  });

  it('keeps a standby helper alive after the handshake deadline', async () => {
    await withHelper(
      `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');\nsetInterval(() => {}, 1000);\n`,
      async (helper, exits) => {
        await sleep(500);
        assert.equal(helper.isAlive(), true);
        assert.equal(helper.isVisible(), false);
        assert.equal(exits.length, 0);
      },
    );
  });

  it('restarts when takeover never reaches bridge ready', async () => {
    await withHelper(
      [
        `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');`,
        `setTimeout(() => {`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ takingOver: true, standby: false, visible: false, loaded: false }) + '\\n');`,
        `}, 80);`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'),
      async (helper, exits) => {
        await sleep(550);
        assert.equal(helper.isAlive(), false);
        assert.equal(exits.length, 1);
      },
    );
  });

  it('clears the takeover handshake timeout after bridge ready and a visible window', async () => {
    await withHelper(
      [
        `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');`,
        `setTimeout(() => {`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ takingOver: true, standby: false, visible: false, loaded: false }) + '\\n');`,
        `  process.stdout.write(${JSON.stringify(`${BRIDGE_PREFIX}${JSON.stringify({ type: 'ready', port: 9 })}`)} + '\\n');`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ visible: true, loaded: true, bounds: { x: 0, y: 0, width: 440, height: 610 } }) + '\\n');`,
        `}, 80);`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'),
      async (helper, exits) => {
        await sleep(550);
        assert.equal(helper.isAlive(), true);
        assert.equal(helper.isVisible(), true);
        assert.equal(exits.length, 0);
      },
    );
  });
});
