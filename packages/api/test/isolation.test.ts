import { join } from 'node:path';
import { CONFIG_FILE } from '@adrien/core';
import { adrText, tmpDir, writeFiles } from '../../core/test/helpers/fixtures.ts';
import { initRepo } from '../../core/test/helpers/git.ts';
import { type ApiOptions, createApp } from '../src/app.ts';

/** An organisation with two workspaces and one log that cannot be served, all cloned under its home. */
function organisation(opts: Partial<ApiOptions> = {}) {
  const home = tmpDir();
  const clone = (name: string, config: string) => {
    writeFiles(join(home, name), {
      [CONFIG_FILE]: config,
      'docs/adr/a.md': adrText({ id: 'ADR-0001', title: `First of ${name}`, status: 'accepted' }),
    });
    initRepo(join(home, name));
    return { name, log: join(home, name) };
  };
  const logs = [
    clone('alpha', 'product: Alpha\n'),
    clone('beta', 'product: Beta\n'),
    clone('broken', 'product: Broken\nadr_dir: ../alpha/docs/adr\n'),
  ];
  const app = createApp({ cwd: tmpDir(), env: {}, logs, isolation: { home, commonUrls: [] }, ...opts });
  const get = async (path: string) => {
    const res = await app.request(path);
    const text = await res.text();
    // Nothing an organisation is answered may say where it sits on the server.
    expect(text).not.toContain(home);
    return { status: res.status, text, body: JSON.parse(text) };
  };
  return { home, get };
}

test('the workspaces of an organisation are served, and the refused log is listed with its reason only', async () => {
  const { get } = organisation();
  const { body } = await get('/api/workspaces');
  expect(body.workspaces.map((w: { name: string }) => w.name)).toEqual(['alpha', 'beta']);
  expect(body.refused).toEqual([{ name: 'broken', message: expect.stringContaining('adr_dir') }]);
  expect((await get('/api/w/beta/adrs/ADR-0001')).body.base.meta.title).toBe('First of beta');
  expect((await get('/api/w/broken/meta')).body.error).toMatchObject({ code: 'CONFIG_INVALID' });
});

test('an unknown or missing workspace name does not list the ones there are', async () => {
  const { get } = organisation();
  for (const path of ['/api/w/zzz/meta', '/api/meta']) {
    const { status, text } = await get(path);
    expect(status).toBe(404);
    expect(text).not.toMatch(/alpha|beta|broken/);
  }
});

test('a request reads only the workspace it names', async () => {
  const asked: string[] = [];
  const token = async (url: string) => {
    asked.push(url);
    return null;
  };
  const home = tmpDir();
  const app = createApp({
    cwd: tmpDir(),
    env: {},
    logs: [
      { name: 'one', log: 'https://localhost:1/acme/one' },
      { name: 'two', log: 'https://localhost:1/acme/two' },
    ],
    isolation: { home, commonUrls: [], token },
  });
  await app.request('/api/w/two/meta');
  expect(asked).toEqual(['https://localhost:1/acme/two']);
});

test('an unexpected error is told to the operator, not to the organisation', async () => {
  const told: Error[] = [];
  const { home, get } = organisation({ onInternalError: (e) => told.push(e) });
  // The index cannot be opened where a folder has taken its place.
  writeFiles(join(home, 'alpha'), { '.adrien/index.db/taken': '' });
  const { status, body } = await get('/api/w/alpha/adrs');
  expect(status).toBe(500);
  expect(body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Something went wrong.' });
  expect(told).toHaveLength(1);
});
