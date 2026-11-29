import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE } from '@adrien/core';
import { adrText, configYaml, sharedLog, tmpDir, writeFiles } from '../../core/test/helpers/fixtures.ts';
import { git, initRepo } from '../../core/test/helpers/git.ts';
import { formatFileDecisions } from '../src/output.ts';
import { runCli, VERSION } from '../src/program.ts';

function run(cwd: string, ...argv: string[]) {
  return runCli(argv, { cwd, env: { ADRIEN_HOME: join(cwd, '.home') } });
}

/** Runs with an injected `ask`, as the real entry point does in a terminal. */
function runAsk(cwd: string, ask: (question: string) => Promise<string>, ...argv: string[]) {
  return runCli(argv, { cwd, env: { ADRIEN_HOME: join(cwd, '.home') }, ask });
}

function log(files: Record<string, string> = {}): string {
  const root = tmpDir();
  writeFiles(root, { [CONFIG_FILE]: configYaml(), ...files });
  return root;
}

test('adrien for labels a common log decision with its workspace; an unreadable common log is a note', async () => {
  const root = log({
    'apps/web/src/a.ts': 'export {};\n',
    [CONFIG_FILE]: configYaml({ common: sharedLog() }),
  });
  const result = await run(root, 'for', 'apps/web/src/a.ts');
  expect(result.code).toBe(0);
  expect(result.stdout).toBe(
    'apps/web/src/a.ts [web]\n  [shared-co] ADR-0009 BINDING Shared rule\n    rule: Shared rule applies.\n',
  );

  const missing = join(root, 'no-such-log');
  const broken = await run(log({ [CONFIG_FILE]: configYaml({ common: missing }) }), 'for', 'README.md');
  expect(broken.stderr).toContain(`note: The common log at ${missing} could not be read`);
});

test('--version prints the package version', async () => {
  const result = await run(tmpDir(), '--version');
  expect(result).toMatchObject({ code: 0, stdout: `${VERSION}\n` });
});

test('init writes the config and prints the setup hint; a second init exits 2', async () => {
  const root = tmpDir();
  const first = await run(root, 'init', '--product', 'acme');
  expect(first.code).toBe(0);
  expect(first.stdout).toBe(
    [
      'Created adrien.config.yaml (product: acme, workspace: acme).',
      'Next:',
      '  1. Add to CODEOWNERS:   adrien-docs/acme/ @your-architects-group',
      '  2. GitLab Premium+: Settings > Repository > Protected branches > require Code Owner approval on the default branch.',
      '  3. In each code repo: adrien init --code-repo --log <path|url> && adrien init --agents',
      '',
    ].join('\n'),
  );
  expect(existsSync(join(root, 'adrien-docs/acme/.gitkeep'))).toBe(true);
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: adrien-docs/acme\n');
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('- security');

  const second = await run(root, 'init', '--product', 'acme');
  expect(second.code).toBe(2);
  expect(second.stderr).toContain('already exists');
});

test('init without a terminal uses adrien-docs/<workspace> and asks nothing', async () => {
  const root = tmpDir();
  const result = await run(root, 'init', '--product', 'Acme Billing');
  expect(result.code).toBe(0);
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: adrien-docs/acme-billing\n');
  expect(existsSync(join(root, 'adrien-docs/acme-billing/.gitkeep'))).toBe(true);
  expect(existsSync(join(root, 'docs/adr'))).toBe(false);
});

test('init --adr-parent writes <parent>/<workspace> without asking', async () => {
  const root = tmpDir();
  const result = await runAsk(
    root,
    () => {
      throw new Error('ask must not be called when --adr-parent is given');
    },
    'init',
    '--product',
    'acme',
    '--adr-parent',
    'decisions/',
  );
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('1. Add to CODEOWNERS:   decisions/acme/ @your-architects-group');
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: decisions/acme\n');
  expect(existsSync(join(root, 'decisions/acme/.gitkeep'))).toBe(true);
});

test('init keeps the --adr-dir value as it is', async () => {
  const root = tmpDir();
  const result = await run(root, 'init', '--product', 'acme', '--adr-dir', 'x/y');
  expect(result.code).toBe(0);
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: x/y\n');
  expect(existsSync(join(root, 'x/y/.gitkeep'))).toBe(true);
});

test('init refuses --adr-parent with --adr-dir and writes nothing', async () => {
  const root = tmpDir();
  const result = await run(root, 'init', '--product', 'acme', '--adr-dir', 'x', '--adr-parent', 'decisions');
  expect(result.code).toBe(2);
  expect(result.stderr).toContain('--adr-parent and --adr-dir cannot be given together');
  expect(existsSync(join(root, CONFIG_FILE))).toBe(false);
  expect(existsSync(join(root, 'x'))).toBe(false);
});

test('init refuses an absolute or escaping parent and writes nothing', async () => {
  for (const parent of ['/abs/decisions', '../outside', 'a/../../outside']) {
    const root = tmpDir();
    const result = await run(root, 'init', '--product', 'acme', '--adr-parent', parent);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('adrien: ');
    expect(existsSync(join(root, CONFIG_FILE))).toBe(false);
  }
});

test('init asks for the parent in a terminal; a typed answer is used', async () => {
  const root = tmpDir();
  const questions: string[] = [];
  const result = await runAsk(
    root,
    async (question) => {
      questions.push(question);
      return ' team-docs ';
    },
    'init',
    '--product',
    'acme',
  );
  expect(result.code).toBe(0);
  expect(questions).toEqual(['Parent folder for the ADRs (adrien-docs): ']);
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: team-docs/acme\n');
});

test('init asks in a terminal; an empty answer means adrien-docs', async () => {
  const root = tmpDir();
  const result = await runAsk(root, async () => '', 'init', '--product', 'acme');
  expect(result.code).toBe(0);
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: adrien-docs/acme\n');
});

test('init keeps an existing docs/adr that holds an ADR', async () => {
  const root = tmpDir();
  writeFiles(root, { 'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A' }) });
  const result = await runAsk(
    root,
    () => {
      throw new Error('ask must not be called when docs/adr holds ADRs');
    },
    'init',
    '--product',
    'acme',
  );
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('Kept the existing ADRs in docs/adr (adr_dir: docs/adr).');
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: docs/adr\n');
  expect(existsSync(join(root, 'adrien-docs'))).toBe(false);
});

test('init keeps an existing docs/adr whose only ADR cannot be read, so check still reports it', async () => {
  const root = tmpDir();
  writeFiles(root, { 'docs/adr/ADR-0001-a.md': '---\nid: ADR-0001\ntitle: [unclosed\n---\n\nBody.\n' });
  const result = await run(root, 'init', '--product', 'acme');
  expect(result.code).toBe(0);
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: docs/adr\n');
  expect(existsSync(join(root, 'adrien-docs'))).toBe(false);
  const check = await run(root, 'check');
  expect(check.stdout + check.stderr).toContain('ADR-0001-a.md');
});

test('a second init asks nothing before it refuses', async () => {
  const root = tmpDir();
  expect((await run(root, 'init', '--product', 'acme')).code).toBe(0);
  const second = await runAsk(
    root,
    () => {
      throw new Error('ask must not be called when the config already exists');
    },
    'init',
    '--product',
    'acme',
  );
  expect(second.code).toBe(2);
  expect(second.stderr).toContain('already exists');
});

test('init writes --adr-dir as it is, even the log root', async () => {
  const root = tmpDir();
  const result = await run(root, 'init', '--product', 'acme', '--adr-dir', '.');
  expect(result.code).toBe(0);
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: .\n');
});

test('init says --adr-parent was not used when it keeps an existing docs/adr', async () => {
  const root = tmpDir();
  writeFiles(root, { 'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A' }) });
  const result = await run(root, 'init', '--product', 'acme', '--adr-parent', 'team-docs');
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(
    'Kept the existing ADRs in docs/adr (adr_dir: docs/adr), so --adr-parent was not used; pass --adr-dir to choose another folder.',
  );
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: docs/adr\n');
  expect(existsSync(join(root, 'team-docs'))).toBe(false);
});

test('init does not keep a docs/adr that holds only a README', async () => {
  const root = tmpDir();
  writeFiles(root, { 'docs/adr/README.md': '# Decisions\n' });
  const result = await runAsk(root, async () => 'team-docs', 'init', '--product', 'acme');
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain('Kept the existing ADRs');
  expect(readFileSync(join(root, CONFIG_FILE), 'utf8')).toContain('adr_dir: team-docs/acme\n');
});

test('init names the workspace after the product unless --workspace overrides it', async () => {
  const derived = tmpDir();
  expect((await run(derived, 'init', '--product', 'Acme Billing')).code).toBe(0);
  expect(readFileSync(join(derived, CONFIG_FILE), 'utf8')).toMatch(/^product: Acme Billing\nworkspace: acme-billing\n/);

  const overridden = tmpDir();
  const result = await run(overridden, 'init', '--product', 'Acme Billing', '--workspace', 'billing');
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('Created adrien.config.yaml (product: Acme Billing, workspace: billing).');
  expect(readFileSync(join(overridden, CONFIG_FILE), 'utf8')).toMatch(/^product: Acme Billing\nworkspace: billing\n/);
});

test('init rejects an invalid --workspace and a product name that yields no workspace', async () => {
  const invalid = tmpDir();
  const bad = await run(invalid, 'init', '--product', 'acme', '--workspace', 'Acme Core');
  expect(bad.code).toBe(2);
  expect(bad.stderr).toContain('lowercase letters');
  expect(existsSync(join(invalid, CONFIG_FILE))).toBe(false);

  const underivable = tmpDir();
  const none = await run(underivable, 'init', '--product', '!!!');
  expect(none.code).toBe(2);
  expect(none.stderr).toContain('Could not derive a workspace name from the product name; pass --workspace <name>.');
  expect(existsSync(join(underivable, CONFIG_FILE))).toBe(false);
});

test('new creates the file; list shows it; list --json parses', async () => {
  const root = log();
  const created = await run(root, 'new', 'Use Postgres', '--tags', 'backend,database');
  expect(created).toMatchObject({ code: 0, stdout: 'Created ADR-0001 docs/adr/ADR-0001-use-postgres.md (proposed)\n' });

  const listed = await run(root, 'list');
  expect(listed.stdout).toBe('ADR-0001  proposed    backend,database  Use Postgres\n');

  const json = JSON.parse((await run(root, '--json', 'list', '--tag', 'database')).stdout);
  expect(json).toMatchObject([{ id: 'ADR-0001', status: 'proposed', layer: 'base' }]);
});

test('new with a near-duplicate title exits 1 with "Possible duplicates"', async () => {
  const root = log();
  await run(root, 'new', 'Use PostgreSQL for the persistence layer');
  const dup = await run(root, 'new', 'Use PostgreSQL for persistence');
  expect(dup.code).toBe(1);
  expect(dup.stdout).toContain('Possible duplicates:');
  expect(dup.stdout).toContain('ADR-0001');
  expect(dup.stdout).toContain('Use --force to create anyway.');
});

test('search postgres finds it', async () => {
  const root = log();
  await run(root, 'new', 'Use Postgres');
  expect((await run(root, 'search', 'postgres')).stdout).toContain('ADR-0001');
});

test('for <file> shows a common decision an accepted exception exempts as EXEMPT, by the exception', async () => {
  const root = log({
    'apps/web/src/a.ts': 'export {};\n',
    'docs/adr/ADR-0001-a.md': adrText({
      id: 'ADR-0001',
      title: 'Local exception',
      status: 'accepted',
      components: ['web'],
      exception_to: ['shared-co/ADR-0009'],
      review_on: '2027-03-04',
      review_rule: 'Local rule applies.',
    }),
    [CONFIG_FILE]: configYaml({ common: sharedLog() }),
  });
  const result = await run(root, 'for', 'apps/web/src/a.ts');
  expect(result.code).toBe(0);
  expect(result.stdout).toBe(
    [
      'apps/web/src/a.ts [web]',
      '  ADR-0001 BINDING Local exception',
      '    rule: Local rule applies.',
      '  [shared-co] ADR-0009 EXEMPT (by ADR-0001) Shared rule',
      '    rule: Shared rule applies.',
      '',
    ].join('\n'),
  );
});

test('for <file> in a monorepo prints the BINDING ADR and its rule', async () => {
  const root = log({
    'apps/web/src/a.ts': 'export {};\n',
    'docs/adr/ADR-0001-a.md': adrText({
      id: 'ADR-0001',
      title: 'Render dates in the user locale',
      status: 'accepted',
      code: ['web:src/**'],
      review_rule: 'Format dates with the locale helper.',
    }),
  });
  const result = await run(root, 'for', 'apps/web/src/a.ts', 'README.md');
  expect(result.code).toBe(0);
  expect(result.stdout).toBe(
    [
      'apps/web/src/a.ts [web]',
      '  ADR-0001 BINDING Render dates in the user locale',
      '    rule: Format dates with the locale helper.',
      'README.md',
      '  (outside every linked component, so no decision can be found for it)',
      '',
    ].join('\n'),
  );
});

test('for <file> says when no decision covers it and lists the decisions anchored elsewhere in its component', async () => {
  const root = log({
    'apps/web/src/new/b.ts': 'export {};\n',
    'docs/adr/ADR-0001-a.md': adrText({
      id: 'ADR-0001',
      title: 'Render dates in the user locale',
      status: 'accepted',
      code: ['web:src/dates/**'],
      review_rule: 'Format dates with the locale helper.',
    }),
  });
  const result = await run(root, 'for', 'apps/web/src/new/b.ts');
  expect(result.code).toBe(0);
  expect(result.stdout).toBe(
    [
      'apps/web/src/new/b.ts [web]',
      '  (no decision covers this file)',
      '  nearby, anchored elsewhere in web (not binding here):',
      '    ADR-0001 Render dates in the user locale  web:src/dates/**',
      '',
    ].join('\n'),
  );
});

test('the for output names the common log of a nearby decision and counts the ones left out', () => {
  const nearby = (id: string, workspace: string | null) => ({
    id,
    title: `Title ${id}`,
    workspace,
    anchors: ['web:src/a/**', 'web:src/b/**'],
  });
  const text = formatFileDecisions([
    {
      file: 'apps/web/src/c.ts',
      component: 'web',
      decisions: [],
      nearby: [nearby('ADR-0002', null), nearby('ADR-0009', 'shared-co')],
      nearby_omitted: 3,
    },
  ]);
  expect(text).toBe(
    [
      'apps/web/src/c.ts [web]',
      '  (no decision covers this file)',
      '  nearby, anchored elsewhere in web (not binding here):',
      '    ADR-0002 Title ADR-0002  web:src/a/**, web:src/b/**',
      '    [shared-co] ADR-0009 Title ADR-0009  web:src/a/**, web:src/b/**',
      '    and 3 more: adrien list --component web',
      '',
    ].join('\n'),
  );
});

test('check exits 0 with "0 errors" on a clean log and 1 on a broken one', async () => {
  const clean = await run(log({ 'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A' }) }), 'check');
  expect(clean).toMatchObject({ code: 0, stdout: '0 errors, 0 warnings\n' });

  const broken = await run(
    log({ 'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A', tags: ['ghost'] }) }),
    'check',
  );
  expect(broken.code).toBe(1);
  expect(broken.stdout).toContain('error  unknown-tag  ADR-0001');
  expect(broken.stdout).toContain('1 errors, 0 warnings');
});

test('show prints the ADR and fails with exit 2 on an unknown id', async () => {
  const root = log({ 'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A' }) });
  expect((await run(root, 'show', 'ADR-0001')).stdout).toContain('title: A');
  const missing = await run(root, 'show', 'ADR-0099');
  expect(missing.code).toBe(2);
  expect(missing.stderr).toBe('adrien: No ADR ADR-0099 in the log\n');
});

test('show links the ADR to its change history on the forge, on a history line and in --json', async () => {
  const root = log({ 'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A' }) });
  initRepo(root);
  git(root, 'remote', 'add', 'origin', 'git@github.com:o/r.git');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const link = 'https://github.com/o/r/commits/main/docs/adr/ADR-0001-a.md';
  expect((await run(root, 'show', 'ADR-0001')).stdout).toContain(`\nhistory: ${link}\n`);
  const json = JSON.parse((await run(root, '--json', 'show', 'ADR-0001')).stdout);
  expect(json).toMatchObject({ id: 'ADR-0001', history_url: link });
});

test('show prints no history line without a remote, and --json has a null history_url', async () => {
  const root = log({ 'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A' }) });
  expect((await run(root, 'show', 'ADR-0001')).stdout).not.toContain('history:');
  const json = JSON.parse((await run(root, '--json', 'show', 'ADR-0001')).stdout);
  expect(json).toHaveProperty('history_url', null);
});

test('outside any config: exit 2 with the init hint and no stack trace', async () => {
  const result = await run(tmpDir(), 'list');
  expect(result.code).toBe(2);
  expect(result.stderr).toContain('adrien init');
  expect(result.stderr).not.toMatch(/\n\s+at /);
});

test('new --template picks the body skeleton; an unknown template exits 2', async () => {
  const root = log();
  await run(root, 'new', 'Small decision', '--template', 'minimal');
  expect(readFileSync(join(root, 'docs/adr/ADR-0001-small-decision.md'), 'utf8')).toContain(
    '\n## Context\n\n## Decision\n\n## Consequences\n',
  );
  const bad = await run(root, 'new', 'Other decision', '--template', 'fancy');
  expect(bad.code).toBe(2);
  expect(bad.stderr).toContain('standard, minimal, madr');
});

const sloppy = adrText(
  { id: 'ADR-0001', title: 'A' },
  '\n## Context\n\nWe store invoices.\n\n##Decision\n\nUse Postgres.\n',
);

test('lint reports style warnings and still exits 0; --strict makes them fail', async () => {
  const root = log({ 'docs/adr/ADR-0001-a.md': sloppy });
  const result = await run(root, 'lint');
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('warning  markdown  ADR-0001');
  expect(result.stdout).toContain('MD018 no-missing-space-atx');
  expect(result.stdout).toContain('0 errors, 1 warnings');
  expect((await run(root, 'lint', '--strict')).code).toBe(1);
});

test('check only reports style with --lint', async () => {
  const root = log({ 'docs/adr/ADR-0001-a.md': sloppy });
  expect((await run(root, 'check')).stdout).toBe('0 errors, 0 warnings\n');
  expect((await run(root, 'check', '--lint')).stdout).toContain('markdown  ADR-0001');
});

test('lint --json lists the diagnostics', async () => {
  const root = log({ 'docs/adr/ADR-0001-a.md': sloppy });
  const json = JSON.parse((await run(root, '--json', 'lint')).stdout);
  expect(json).toMatchObject({ errors: 0, warnings: 1, diagnostics: [{ code: 'markdown', id: 'ADR-0001' }] });
});

test('new --review-on records the date, and check flags it once it has passed', async () => {
  const root = log();
  const created = await run(root, 'new', 'Revisit this', '--review-on', '2020-01-01', '--review-rule', 'A rule.');
  expect(created.code).toBe(0);
  expect(readFileSync(join(root, 'docs/adr/ADR-0001-revisit-this.md'), 'utf8')).toContain('review_on: 2020-01-01');
  expect((await run(root, 'check')).stdout).toContain('warning  review-due  ADR-0001');
  expect((await run(root, 'new', 'Bad date', '--review-on', 'soon')).code).toBe(2);
});

test('new --exception-to records the references', async () => {
  const root = log();
  const created = await run(root, 'new', 'Depart from it', '--exception-to', 'shared/ADR-0009,shared/ADR-0010');
  expect(created.code).toBe(0);
  const text = readFileSync(join(root, 'docs/adr/ADR-0001-depart-from-it.md'), 'utf8');
  expect(text).toContain('exception_to: [shared/ADR-0009, shared/ADR-0010]');
  expect((await run(root, 'new', 'Bad ref', '--exception-to', 'ADR-0001')).code).toBe(2);
});

test('export prints the index, writes it with --out using links relative to the file, and rejects a bad format', async () => {
  const root = log({
    'docs/adr/ADR-0001-a.md': adrText({ id: 'ADR-0001', title: 'A', status: 'accepted', review_rule: 'Rule.' }),
  });
  expect((await run(root, 'export')).stdout).toContain('| [ADR-0001](docs/adr/ADR-0001-a.md) | A | accepted |');
  expect((await run(root, 'export', '--format', 'llms')).stdout).toContain(
    '- [ADR-0001: A](docs/adr/ADR-0001-a.md): Rule.',
  );

  const written = await run(root, 'export', '--out', 'docs/index.md');
  expect(written.stdout).toBe('Wrote docs/index.md\n');
  expect(readFileSync(join(root, 'docs/index.md'), 'utf8')).toContain('[ADR-0001](adr/ADR-0001-a.md)');
  expect((await run(root, 'export', '--format', 'pdf')).code).toBe(2);
});

test('for says so when no default branch can be found, and still lists the decisions', async () => {
  const root = log({
    'apps/web/src/a.ts': 'export {};\n',
    'docs/adr/ADR-0001-a.md': adrText({
      id: 'ADR-0001',
      title: 'Render dates in the user locale',
      status: 'accepted',
      code: ['web:src/**'],
      review_rule: 'Use the helper.',
    }),
  });
  initRepo(root);
  git(root, 'branch', '-m', 'trunk');
  const result = await run(root, 'for', 'apps/web/src/a.ts');
  expect(result.stdout).toContain('ADR-0001 BINDING');
  expect(result.stderr).toMatch(/^note: No default branch/);
  expect((await run(log(), 'for', 'README.md')).stderr).toBe('');
});
