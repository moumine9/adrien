import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE } from '@adrien/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { adrText, configYaml, tmpDir, writeFiles } from '../../core/test/helpers/fixtures.ts';
import { git, initRepo } from '../../core/test/helpers/git.ts';
import { createAdrienServer } from '../src/server.ts';

const ADR = 'docs/adr/ADR-0001-dates.md';

/** An agent of an organisation whose log was cloned under its home. */
async function organisation(files: Record<string, string> = {}) {
  const home = tmpDir();
  const log = join(home, 'log');
  const meta = { id: 'ADR-0001', title: 'Render dates in the user locale', status: 'accepted' as const };
  writeFiles(log, {
    [CONFIG_FILE]: configYaml(),
    [ADR]: adrText({ ...meta, components: ['web'], code: ['web:src/**'], review_rule: 'Use the locale helper.' }),
    ...files,
  });
  initRepo(log);
  git(log, 'remote', 'add', 'origin', 'https://github.com/acme/mono.git');
  const errors: Error[] = [];
  const server = createAdrienServer({
    cwd: tmpDir(),
    log,
    env: {},
    isolation: { home, commonUrls: [] },
    onInternalError: (e) => errors.push(e),
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientSide);
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    // Nothing an organisation is answered may say where it sits on the server.
    expect(JSON.stringify(result)).not.toContain(home);
    const text = (result.content as { text: string }[])[0]?.text ?? '';
    // biome-ignore lint/suspicious/noExplicitAny: tool output is untyped JSON and each test asserts its own shape
    return { isError: result.isError === true, structured: result.structuredContent as any, text };
  };
  return { client, call, log, errors };
}

test('an isolated server offers the tools that read, and speaks of no other', async () => {
  const { client, call, log } = await organisation();
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(['adr_for_files', 'adr_get', 'adr_list', 'adr_search']);
  expect(JSON.stringify(tools) + client.getInstructions()).not.toContain('adr_propose');
  expect(client.getInstructions()).toContain('adr_for_files');
  const before = readFileSync(join(log, ADR), 'utf8');
  const refused = await call('adr_propose', {
    title: 'A new one',
    context: 'c',
    decision: 'd',
    rationale: 'r',
    review_rule: 'r',
  });
  expect(refused.isError).toBe(true);
  expect(readFileSync(join(log, ADR), 'utf8')).toBe(before);
});

test('an isolated server answers for the files of a repository, once it is named', async () => {
  const { call } = await organisation();
  const paths = ['apps/web/src/a.ts'];
  const found = await call('adr_for_files', { paths, repository: 'git@github.com:acme/mono.git' });
  expect(found.structured.files[0].decisions).toMatchObject([{ id: 'ADR-0001', binding: true }]);
  expect(await call('adr_for_files', { paths })).toMatchObject({ isError: true });
  expect((await call('adr_list')).structured.results).toHaveLength(1);
  expect((await call('adr_search', { query: 'locale' })).structured.results).toHaveLength(1);
  expect((await call('adr_get', { id: 'ADR-0001' })).structured.base.meta.title).toBe(
    'Render dates in the user locale',
  );
});

test('an isolated server serves nothing that leads outside its home', async () => {
  const { call } = await organisation({ [CONFIG_FILE]: 'product: Acme\nadr_dir: ../elsewhere\n' });
  expect(await call('adr_list')).toMatchObject({ isError: true, text: expect.stringContaining('adr_dir') });
});

test('an unexpected error is told to the operator only', async () => {
  const { call, log, errors } = await organisation();
  // The index cannot be opened: its folder is a file.
  rmSync(join(log, '.adrien'), { recursive: true, force: true });
  writeFileSync(join(log, '.adrien'), '');
  expect(await call('adr_list')).toEqual({
    isError: true,
    structured: undefined,
    text: 'INTERNAL_ERROR: Something went wrong.',
  });
  expect(errors).toHaveLength(1);
});
