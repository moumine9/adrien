import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { AdrienError } from './errors.ts';
import { assertWithin, type LogLimits, tooLarge } from './limits.ts';
import { toPosix } from './log.ts';
import { canonicalPath } from './paths.ts';

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;
/**
 * A repository may commit a folder laid out like a git directory, whose config git would then obey, commands included.
 * With this, git enters a bare repository only when one is named to it.
 */
const HARDENING = ['-c', 'safe.bareRepository=explicit'];
// Windows looks for a program in the current folder first, unless this is set: a repository could commit a `git.exe`.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

/** The first git that knows `safe.bareRepository`; an older one ignores it without a word. */
const SAFE_GIT = [2, 38] as const;

/** Throws when git is missing or too old to keep a repository from running commands: a hosted server must not start. */
export async function assertSafeGit(version = () => git('.', ['--version'])): Promise<void> {
  const [, major, minor] = /(\d+)\.(\d+)/.exec((await version()) ?? '') ?? [];
  const found = [Number(major ?? 0), Number(minor ?? 0)] as const;
  if (found[0] > SAFE_GIT[0] || (found[0] === SAFE_GIT[0] && found[1] >= SAFE_GIT[1])) return;
  throw new AdrienError('CONFIG_INVALID', `Adrien needs git ${SAFE_GIT.join('.')} or later here.`);
}

/** Runs git; resolves stdout, or null when git fails (not a repo, unknown ref, offline…). */
export async function git(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  maxBytes = MAX_BUFFER,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [...HARDENING, ...args], {
      cwd,
      env,
      maxBuffer: maxBytes,
      encoding: 'utf8',
    });
    return stdout;
  } catch {
    return null;
  }
}

export async function gitToplevel(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  const out = await git(dir, ['rev-parse', '--show-toplevel']);
  return out ? canonicalPath(resolve(out.trim())) : null;
}

/** Stops a process and those it started: the helper git talks to a server with would otherwise outlive it. */
function stopAll(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  if (process.platform !== 'win32') {
    try {
      process.kill(-(child.pid as number), signal);
    } catch {
      // Nothing is left to stop.
    }
    return;
  }
  const taskkill = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  // Without it, git alone is stopped.
  taskkill.on('error', () => child.kill());
}

/** Runs a git command that reaches a server for an organisation; false when it fails or takes longer than `timeoutMs`. */
export function gitWithin(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  graceMs = 3000,
): Promise<boolean> {
  return new Promise((done) => {
    const detached = process.platform !== 'win32';
    const child = spawn('git', [...HARDENING, ...args], { cwd, env, stdio: 'ignore', detached });
    // Asked first, since git then removes its own locks; made to soon after, in case it does not listen.
    let stopped = false;
    const timers = [
      setTimeout(() => {
        stopped = true;
        stopAll(child, 'SIGTERM');
      }, timeoutMs),
      setTimeout(() => stopAll(child, 'SIGKILL'), timeoutMs + graceMs),
    ];
    const end = (ok: boolean) => {
      timers.forEach(clearTimeout);
      done(ok);
    };
    child.on('error', () => end(false));
    child.on('exit', (code) => {
      // Git has cleaned up after itself by now: a helper that did not listen has nothing left to do.
      if (stopped) stopAll(child, 'SIGKILL');
      end(code === 0);
    });
  });
}

async function isCommit(repoDir: string, ref: string): Promise<boolean> {
  return (await git(repoDir, ['rev-parse', '--verify', '-q', '--end-of-options', `${ref}^{commit}`])) !== null;
}

/** The ref that holds the binding version of the log: origin's default branch, else a local main/master. */
export async function resolveBaseRef(repoDir: string): Promise<string | null> {
  const originHead = (await git(repoDir, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']))?.trim();
  const candidates = [originHead, 'origin/main', 'origin/master', 'main', 'master'];
  for (const ref of candidates) if (ref && (await isCommit(repoDir, ref))) return ref;
  return null;
}

/** Splits `git cat-file --batch` output, whose object sizes are in bytes. */
function parseBatch(out: Buffer, paths: string[]): Array<{ path: string; text: string }> {
  const files: Array<{ path: string; text: string }> = [];
  let pos = 0;
  for (const path of paths) {
    const eol = out.indexOf(10, pos);
    const header = out.subarray(pos, eol).toString('utf8');
    pos = eol + 1;
    const size = /^\S+ blob (\d+)$/.exec(header)?.[1];
    if (size === undefined) continue; // "missing" or not a blob
    files.push({ path, text: out.subarray(pos, pos + Number(size)).toString('utf8') });
    pos += Number(size) + 1;
  }
  return files;
}

function catFileBatch(repoDir: string, specs: string[]): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = spawn('git', [...HARDENING, 'cat-file', '--batch', '-z'], { cwd: repoDir });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', fail);
    child.on('close', (code) =>
      code === 0 ? done(Buffer.concat(chunks)) : fail(new Error(`git cat-file exited ${code}`)),
    );
    child.stdin.end(specs.map((s) => `${s}\0`).join(''));
  });
}

function sizedEntry(entry: string): { path: string; size: number } {
  const tab = entry.indexOf('\t');
  return {
    path: entry.slice(tab + 1),
    size: Number.parseInt(entry.slice(0, tab).split(' ').at(-1) as string, 10) || 0,
  };
}

/** Files ending in `suffix` under `subdir` at `ref`, with paths relative to `repoDir` (the repo's top level). */
export async function readTreeAtRef(
  repoDir: string,
  ref: string,
  subdir: string,
  suffix = '',
  limits?: LogLimits,
): Promise<Array<{ path: string; text: string }>> {
  // Sizes are asked only when they matter: git then looks every file up, those of no interest included.
  const shape = limits ? '-l' : '--name-only';
  // ls-tree takes no `--` after --end-of-options: it would list a file named `--` as one more path.
  const listing = await git(
    repoDir,
    ['ls-tree', '-r', '-z', shape, '--end-of-options', ref, subdir || '.'],
    undefined,
    limits?.listing,
  );
  // The ref is known to exist, so a listing that fails under a limit is one that is too long.
  if (listing === null && limits) throw tooLarge('it has too many files');
  if (!listing) return [];
  // With sizes, an entry is `<mode> <type> <object> <size>\t<path>`; what is not a file has `-` for its size.
  const entries = listing
    .slice(0, -1)
    .split('\0')
    .map((entry) => (limits ? sizedEntry(entry) : { path: entry, size: 0 }))
    .filter(({ path }) => path.endsWith(suffix));
  if (!entries.length) return [];
  assertWithin(entries, limits);
  const paths = entries.map(({ path }) => path);
  return parseBatch(
    await catFileBatch(
      repoDir,
      paths.map((p) => `${ref}:${p}`),
    ),
    paths,
  );
}

/**
 * The files a range changes (added, copied, deleted, modified or renamed), relative to the repo's top level. Null when
 * git fails, for instance on an unknown ref or on two refs with no shared history; an empty list when nothing changed.
 */
export async function changedFiles(repoDir: string, base: string, head: string): Promise<string[] | null> {
  const out = await git(repoDir, [
    'diff',
    '--name-only',
    // Without renames a moved file shows only its new path, and moving a file out of a governed place goes unseen.
    '--no-renames',
    '--diff-filter=ACDMRT',
    '-z',
    '--end-of-options',
    `${base}...${head}`,
  ]);
  return out === null ? null : out.split('\0').filter(Boolean).map(toPosix);
}

/** The text of one file at `ref`, or null when the ref or the file does not exist. Throws when it is over the limits. */
export async function readFileAtRef(
  repoDir: string,
  ref: string,
  path: string,
  limits?: LogLimits,
): Promise<string | null> {
  const object = `${ref}:${path}`;
  if (limits)
    assertWithin([{ path, size: Number(await git(repoDir, ['cat-file', '-s', '--end-of-options', object])) }], limits);
  return git(repoDir, ['show', '--end-of-options', object]);
}

export async function remoteUrl(repoDir: string, remote = 'origin', env?: NodeJS.ProcessEnv): Promise<string | null> {
  return (await git(repoDir, ['remote', 'get-url', remote], env))?.trim() || null;
}

export async function fetchOrigin(repoDir: string): Promise<boolean> {
  return (await git(repoDir, ['fetch', '--quiet', 'origin'])) !== null;
}

function walk(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(dir, child));
    else out.push(child);
  }
  return out;
}

/** Whether the path is there (a symlink counts, even a dangling one). Any failure to look, such as ENOENT or ENOTDIR, means it is not. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Tracked and untracked (non-ignored) files under `subdir`, relative to `subdir`; throws when limits are given and passed. */
export async function listFiles(repoDir: string, subdir = '', limits?: LogLimits): Promise<string[]> {
  const root = join(repoDir, subdir);
  if (!existsSync(root)) return [];
  const out = await git(root, ['ls-files', '-z', '-co', '--exclude-standard', '--', '.'], undefined, limits?.listing);
  if (out === null && limits) throw tooLarge('its repository has too many files');
  if (out !== null)
    return out
      .split('\0')
      .filter((path) => path && present(join(root, path)))
      .map(toPosix);
  return walk(root);
}
