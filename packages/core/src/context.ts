import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import YAML from 'yaml';
import { CODE_CONFIG_FILE, CONFIG_FILE, findUp, type LogConfig, loadCodeRepoConfig, loadLogConfig } from './config.ts';
import { assertConfigConfined, assertLinksConfined, assertNoCommittedState } from './confine.ts';
import { AdrienError } from './errors.ts';
import { git, gitToplevel, gitWithin, remoteUrl, resolveBaseRef } from './git.ts';
import { assertWithin, HOSTED_LIMITS } from './limits.ts';
import { toPosix } from './log.ts';
import { canonicalPath, isInside } from './paths.ts';
import { assertIsolatedUrl, isolatedEnv } from './remote.ts';
import { isGitUrl, normalizeRepoUrl } from './repo-url.ts';

export interface CodeRepoContext {
  root: string;
  components: string[];
}

/**
 * What keeps one organisation of a hosted server apart from the others (ADR-0040). Self-hosted, there is none: one
 * operator owns every log, and a log's files are trusted.
 */
export interface Isolation {
  /**
   * Lets a log be named by a `file:` URL or by a path outside `home`, which read the server's disk: for tests, never for
   * a hosted server.
   */
  allowLocalLogs?: boolean;
  /** A short-lived token for one of this organisation's repositories, or null when it needs none. */
  token?: (url: string) => Promise<string | null>;
  /** Where this organisation's clones are cached, instead of the server's own Adrien home. */
  home: string;
  /** How long git may take to clone or fetch one of its logs, in milliseconds: a server that never answers holds it. */
  gitTimeoutMs?: number;
  /** The git URLs of the logs of the organisation's workspaces: the only URLs a `common` field may name. */
  commonUrls: readonly string[];
}

export interface Context {
  cwd: string;
  logRoot: string;
  config: LogConfig;
  /** True for a cached clone of a remote log: proposals must go through a real checkout. */
  readOnly: boolean;
  /** The path or URL the log was resolved from, for messages. */
  logSource: string;
  codeRepo: CodeRepoContext | null;
  env: NodeJS.ProcessEnv;
  isolation?: Isolation;
}

export interface ResolveOptions {
  cwd: string;
  log?: string;
  env?: NodeJS.ProcessEnv;
  isolation?: Isolation;
}

const NOT_FOUND =
  'No Adrien log found. Run `adrien init` in your ADR log repo, or `adrien init --code-repo --log <path|url>` in a code repo.';

export function adrienHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.ADRIEN_HOME || join(homedir(), '.adrien');
}

/** For a git question about a clone that reaches no network: nothing under isolation is answered by the server's config. */
async function localEnv(rules?: Isolation): Promise<NodeJS.ProcessEnv | undefined> {
  return rules ? isolatedEnv(null, rules) : undefined;
}

const GIT_TIMEOUT_MS = 60_000;

/** Runs git on a log; false when it fails. Self-hosted, a slow server is the operator's own to wait for or stop. */
async function run(cwd: string, args: string[], env?: NodeJS.ProcessEnv, rules?: Isolation): Promise<boolean> {
  if (rules && env) return gitWithin(cwd, args, env, rules.gitTimeoutMs ?? GIT_TIMEOUT_MS);
  return (await git(cwd, args, env)) !== null;
}

export async function ensureCachedClone(url: string, home: string, rules?: Isolation): Promise<string> {
  if (rules) assertIsolatedUrl(url, rules);
  const local = await localEnv(rules);
  const identity = normalizeRepoUrl(url);
  const prefix = identity.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(-40);
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 24);
  const dir = join(home, 'cache', `${prefix}-${hash}`);
  if (existsSync(join(dir, '.git'))) {
    const origin = await remoteUrl(dir, 'origin', local);
    try {
      if (origin && normalizeRepoUrl(origin) === identity) return dir;
    } catch {
      // A malformed origin cannot identify the requested log either.
    }
    throw new AdrienError('CONFIG_INVALID', `Expected cached ADR log origin ${url}, found ${origin ?? 'no origin'}`);
  }
  const running = cloning.get(dir);
  if (running) return running;
  const clone = cloneInto(url, dir, rules).finally(() => cloning.delete(dir));
  cloning.set(dir, clone);
  return clone;
}

/** The clones this process is making, so that requests for one log share one. */
const cloning = new Map<string, Promise<string>>();

/** Clones beside `dir`, then renames: a clone that was interrupted is never taken for a whole one. */
async function cloneInto(url: string, dir: string, rules?: Isolation): Promise<string> {
  mkdirSync(dirname(dir), { recursive: true });
  const part = `${dir}.${randomUUID().slice(0, 8)}.part`;
  try {
    const env = rules && (await isolatedEnv(url, rules));
    if (!(await run(dirname(dir), ['clone', '--quiet', url, part], env, rules))) {
      throw new AdrienError('CONFIG_INVALID', `Could not clone the ADR log from ${url}`);
    }
    try {
      renameSync(part, dir);
    } catch (e) {
      // Another process may have made the same clone meanwhile: it is as good.
      if (!existsSync(join(dir, '.git'))) throw e;
    }
    return dir;
  } finally {
    rmSync(part, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Brings a cached clone up to date. Throws when it cannot, so a caller never reports success on a stale copy. */
export async function syncCachedClone(dir: string, rules?: Isolation): Promise<void> {
  const local = await localEnv(rules);
  const env = rules && (await isolatedEnv(await remoteUrl(dir, 'origin', local), rules));
  if (!(await run(dir, ['fetch', '--quiet', 'origin'], env, rules))) {
    throw new AdrienError(
      'CONFIG_INVALID',
      'Could not fetch the ADR log from its origin: showing the last copy it had.',
    );
  }
  const ref = (await resolveBaseRef(dir)) ?? 'origin/HEAD';
  // A checkout runs the filters git is configured with: it gets the same environment as the fetch.
  if (!(await run(dir, ['checkout', '--quiet', ...(rules ? ['--force'] : []), '--detach', ref], env, rules))) {
    throw new AdrienError('CONFIG_INVALID', `Could not check out ${ref} in the cached ADR log.`);
  }
  // What was just fetched has not been judged yet.
  if (rules) assertLinksConfined(dir);
}

async function locate(log: string, baseDir: string, home: string, rules?: Isolation) {
  if (isGitUrl(log)) return { logRoot: await ensureCachedClone(log, home, rules), readOnly: true, logSource: log };
  const logRoot = resolve(baseDir, log);
  if (rules && !rules.allowLocalLogs && !isInside(canonicalPath(logRoot), canonicalPath(rules.home))) {
    throw new AdrienError('CONFIG_INVALID', 'An organisation is served only from its own clones.');
  }
  return { logRoot, readOnly: false, logSource: logRoot };
}

async function detectCodeRepo(cwd: string, logRoot: string, config: LogConfig): Promise<CodeRepoContext | null> {
  const codeConfigDir = findUp(cwd, CODE_CONFIG_FILE);
  const root = codeConfigDir ?? (await gitToplevel(cwd)) ?? (isInside(cwd, logRoot) ? logRoot : null);
  if (!root) return null;

  const override = codeConfigDir ? loadCodeRepoConfig(codeConfigDir)?.components : undefined;
  if (override) return { root, components: override };

  const remote = await remoteUrl(root);
  const identity = remote ? normalizeRepoUrl(remote) : null;
  const logTop = (await gitToplevel(logRoot)) ?? logRoot;
  const components = Object.entries(config.components)
    .filter(([, def]) =>
      def.repo === '.' ? root === logTop : def.repo !== undefined && normalizeRepoUrl(def.repo) === identity,
    )
    .map(([id]) => id);
  return components.length ? { root, components } : null;
}

/** The config of an isolated log, read only once nothing in its clone can lead outside it (ADR-0040). */
async function loadConfinedConfig(logRoot: string): Promise<LogConfig> {
  const clone = (await gitToplevel(logRoot)) ?? logRoot;
  try {
    assertLinksConfined(clone);
    await assertNoCommittedState(clone);
    const size = statSync(join(logRoot, CONFIG_FILE), { throwIfNoEntry: false })?.size ?? 0;
    assertWithin([{ path: CONFIG_FILE, size }], HOSTED_LIMITS);
    const config = loadLogConfig(logRoot);
    assertConfigConfined(clone, logRoot, config);
    return config;
  } catch (e) {
    // A customer reads this message: where their clone sits on the server is not theirs to know.
    const known = e instanceof AdrienError ? e : new AdrienError('CONFIG_INVALID', `Cannot read ${CONFIG_FILE}`);
    const message = known.message.replaceAll(join(clone, '/'), '').replaceAll(clone, 'the repository');
    throw new AdrienError(known.code, message);
  }
}

export async function resolveContext(opts: ResolveOptions): Promise<Context> {
  const env = opts.env ?? process.env;
  const cwd = canonicalPath(resolve(opts.cwd));
  const home = opts.isolation?.home ?? adrienHome(env);
  let located: { logRoot: string; readOnly: boolean; logSource: string };
  if (opts.log) {
    located = await locate(opts.log, cwd, home, opts.isolation);
  } else if (opts.isolation) {
    throw new AdrienError('CONFIG_NOT_FOUND', 'No log was named: an organisation has no log of its own to discover.');
  } else {
    const logDir = findUp(cwd, CONFIG_FILE);
    const codeConfigDir = logDir ? null : findUp(cwd, CODE_CONFIG_FILE);
    const codeConfig = codeConfigDir ? loadCodeRepoConfig(codeConfigDir) : null;
    if (logDir) located = { logRoot: logDir, readOnly: false, logSource: logDir };
    else if (codeConfig && codeConfigDir) located = await locate(codeConfig.log, codeConfigDir, home, opts.isolation);
    else throw new AdrienError('CONFIG_NOT_FOUND', NOT_FOUND);
  }
  located = { ...located, logRoot: canonicalPath(located.logRoot) };
  const config = opts.isolation ? await loadConfinedConfig(located.logRoot) : loadLogConfig(located.logRoot);
  // An organisation's server holds no code: whatever surrounds its working directory is its own, not the customer's.
  const codeRepo = opts.isolation ? null : await detectCodeRepo(cwd, located.logRoot, config);
  return { cwd, ...located, config, codeRepo, env, ...(opts.isolation ? { isolation: opts.isolation } : {}) };
}

export const componentRoot = (config: LogConfig, id: string): string =>
  toPosix(config.components[id]?.root ?? '')
    .replace(/^(\.\/)+/, '')
    .replace(/^\.$/, '')
    .replace(/\/+$/, '');

/** Maps a file (relative to `ctx.cwd`, `\` or `/`) to the component whose root is its longest prefix. */
export function componentForPath(ctx: Context, path: string): { component: string; relPath: string } | null {
  if (!ctx.codeRepo) return null;
  const abs = resolve(ctx.cwd, path.replace(/\\/g, '/'));
  if (!isInside(abs, ctx.codeRepo.root)) return null;
  const rel = toPosix(relative(ctx.codeRepo.root, abs));
  let best: { component: string; root: string } | null = null;
  for (const component of ctx.codeRepo.components) {
    const root = componentRoot(ctx.config, component);
    const matches = root === '' || rel === root || rel.startsWith(`${root}/`);
    if (matches && (!best || root.length > best.root.length)) best = { component, root };
  }
  if (!best) return null;
  return { component: best.component, relPath: best.root ? rel.slice(best.root.length + 1) : rel };
}

/** Splits a `;`-separated environment list, trimming each entry and dropping the empty ones. */
export function splitEntries(text: string | undefined): string[] {
  return (text ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/**
 * Local checkouts of components: `<ADRIEN_HOME>/checkouts.yaml` (or its former name, `workspace.yaml`, read only when
 * there is no `checkouts.yaml`), overridden by `ADRIEN_REPOS="a=/x;b=C:\\y"`.
 */
export function checkoutPaths(env: NodeJS.ProcessEnv): Record<string, string> {
  const paths: Record<string, string> = {};
  const home = adrienHome(env);
  const file = [join(home, 'checkouts.yaml'), join(home, 'workspace.yaml')].find((candidate) => existsSync(candidate));
  if (file) {
    const data = YAML.parse(readFileSync(file, 'utf8')) as { components?: Record<string, string> } | null;
    Object.assign(paths, data?.components ?? {});
  }
  for (const entry of splitEntries(env.ADRIEN_REPOS)) {
    const eq = entry.indexOf('=');
    if (eq > 0) paths[entry.slice(0, eq).trim()] = entry.slice(eq + 1).trim();
  }
  return paths;
}

/** The checkouts a context may look into: none in an isolated one, since they are the server's own. */
export const checkoutPathsOf = (ctx: Context): Record<string, string> => (ctx.isolation ? {} : checkoutPaths(ctx.env));
