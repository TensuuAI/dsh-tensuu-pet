import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import * as plugin from './index.ts';

const prevNoDesktop = process.env.DSH_TENSUU_PET_NO_DESKTOP;

afterEach(() => {
  if (prevNoDesktop === undefined) delete process.env.DSH_TENSUU_PET_NO_DESKTOP;
  else process.env.DSH_TENSUU_PET_NO_DESKTOP = prevNoDesktop;
});

describe('Cordis plugin contract (@tensuuai/dsh-tensuu-pet)', () => {
  it('exports functional plugin fields without default export', () => {
    assert.equal(plugin.name, 'tensuu-pet');
    assert.deepEqual(plugin.inject, []);
    assert.equal(typeof plugin.apply, 'function');
    assert.ok(plugin.Config);
    assert.equal('default' in plugin, false);
  });

  it('mounts actively on a Cordis Context, hot-binds webServer, and disposes cleanly', async () => {
    process.env.DSH_TENSUU_PET_NO_DESKTOP = '1';
    const ctx = new Context();
    let registeredPath = '';
    let unregistered = false;
    ctx.provide('webServer', {
      register(route: { path: string }) {
        registeredPath = route.path;
        return () => {
          unregistered = true;
        };
      },
    });
    const fork = ctx.plugin(plugin as unknown as Parameters<Context['plugin']>[0], {
      enabled: false,
      autoExpandCard: false,
    });
    await fork;
    assert.ok(fork.uid);
    assert.equal(registeredPath, '/dsh-tensuu-pet');
    await fork.dispose();
    assert.equal(fork.uid, null);
    assert.equal(unregistered, true);
  });
});
