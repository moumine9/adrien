import { isAbsolute, resolve } from 'node:path';
import { workspaceNameOf } from './config.ts';
import { adrienHome, type Context, ensureCachedClone, resolveContext } from './context.ts';
import { AdrienError } from './errors.ts';
import { adrsForFiles, type FileDecisions, unverifiedBaseNote } from './for-files.ts';
import { gitToplevel } from './git.ts';
import { contextInRepository } from './in-repository.ts';
import { canonicalPath, isInside } from './paths.ts';
import { isGitUrl, normalizeRepoUrl } from './repo-url.ts';
import { type LogView, loadLogView } from './view.ts';

/** The common log a product names in its `common` field: the decisions it holds bind the product. */
export interface CommonLog {
  name: string;
  ctx: Context;
  view: LogView;
}

/** An unreadable common log: where it is named, and why it could not be read. */
export interface UnreadableCommon {
  /** `unreachable`: it could not be reached (a missing path, a failed clone). `invalid`: it was read but cannot serve as a common log. */
  kind: 'unreachable' | 'invalid';
  location: string;
  message: string;
}

/** The common log of a product, or why it cannot be read. Null when the product names none. */
export type CommonResolution = { common: CommonLog } | { unreadable: UnreadableCommon };

/**
 * The one answer an isolated organisation gets for a common log it may not use or that cannot be read, so that it says
 * nothing about what exists outside the organisation.
 */
const NOT_READABLE = 'it is not a log of this organisation that can be read';

/**
 * Where to read the log `ctx` names as `source`, or null when its organisation may not: in an isolated context only a
 * URL of one of its own logs (the one it registered, not the one the log wrote) or a relative path inside the same clone.
 */
async function commonLocation(ctx: Context, source: string): Promise<string | null> {
  const rules = ctx.isolation;
  if (isGitUrl(source)) {
    if (!rules) return source;
    const wanted = normalizeRepoUrl(source);
    return rules.commonUrls.find((url) => normalizeRepoUrl(url) === wanted) ?? null;
  }
  const path = resolve(ctx.logRoot, source);
  if (!rules) return path;
  if (isAbsolute(source)) return null;
  const clone = (await gitToplevel(ctx.logRoot)) ?? ctx.logRoot;
  // The resolved path is what gets read, so a link changed after the check is not followed.
  const real = canonicalPath(path);
  return isInside(real, clone) ? real : null;
}

/**
 * Reads the common log of `ctx` without throwing, so a product's own decisions can still be shown when it is
 * unreachable. A relative path resolves against the product log root, as a `--log` entry does. The common log's own
 * `common` field is ignored: a common log does not chain to another.
 */
export async function readCommon(ctx: Context, env?: NodeJS.ProcessEnv): Promise<CommonResolution | null> {
  const source = ctx.config.common;
  if (source === undefined) return null;
  const refused: CommonResolution = { unreadable: { kind: 'unreachable', location: source, message: NOT_READABLE } };
  try {
    const log = await commonLocation(ctx, source);
    if (log === null) return refused;
    const commonCtx = await resolveContext({ cwd: ctx.cwd, log, env: env ?? ctx.env, isolation: ctx.isolation });
    if (commonCtx.logRoot === ctx.logRoot) {
      return {
        unreadable: {
          kind: 'invalid',
          location: source,
          message: 'it is the product log itself, which cannot be its own common log',
        },
      };
    }
    const name = workspaceNameOf(commonCtx.config);
    if (name === null) {
      return {
        unreadable: {
          kind: 'invalid',
          location: source,
          message:
            'it has no usable workspace name: set `workspace:` in its adrien.config.yaml, because references to its decisions must match its own name',
        },
      };
    }
    return { common: { name, ctx: commonCtx, view: await loadLogView(commonCtx.logRoot, commonCtx.config) } };
  } catch (e) {
    // The error of a failed read can name paths on the server: an isolated organisation gets none of it.
    if (ctx.isolation) return refused;
    return { unreadable: { kind: 'unreachable', location: source, message: (e as Error).message } };
  }
}

/**
 * Where the cached clone of the common log is, when the product names it by a git URL; null for a path or no common
 * log. A long-running server refreshes it, because a cached clone is reused without a fetch.
 */
export async function commonCloneDir(ctx: Context, env?: NodeJS.ProcessEnv): Promise<string | null> {
  const source = ctx.config.common;
  if (source === undefined || !isGitUrl(source)) return null;
  const rules = ctx.isolation;
  if (!rules) return ensureCachedClone(source, adrienHome(env ?? ctx.env));
  try {
    const url = await commonLocation(ctx, source);
    return url === null ? null : await ensureCachedClone(url, rules.home, rules);
  } catch {
    return null;
  }
}

/**
 * The common log of `ctx` (strict), or null when `ctx` names none. Throws an AdrienError naming the `common` field
 * when the common log cannot be read.
 */
export async function resolveCommon(ctx: Context, env?: NodeJS.ProcessEnv): Promise<CommonLog | null> {
  const result = await readCommon(ctx, env);
  if (result && 'unreadable' in result) {
    const { location, message } = result.unreadable;
    throw new AdrienError(
      'CONFIG_NOT_FOUND',
      `The common log named by the \`common\` field of ${ctx.logSource} (${location}) cannot be read: ${message}`,
    );
  }
  return result ? result.common : null;
}

/**
 * A note for callers that show decisions: the common log could not be read, so its decisions are not shown. Null when
 * there is no common log or it was read.
 */
export function commonUnreadableNote(result: CommonResolution | null): string | null {
  if (!result || !('unreadable' in result)) return null;
  return `The common log at ${result.unreadable.location} could not be read, so its decisions are not shown: ${result.unreadable.message}`;
}

export interface FilesWithCommon {
  files: FileDecisions[];
  /** The product log's verification warning: its default branch is missing. */
  notes: string[];
  /** About the common log: its default branch is missing, or it could not be read. */
  commonNotes: string[];
}

/**
 * The decisions that govern `paths`, the product's own and its common log's, with the notes a caller shows. An
 * unreadable common log leaves the product's own decisions in place and adds a note. With `repository`, the paths are
 * those of that code repository, relative to its root; without it, those of the folder the server runs in.
 */
export async function forFilesWithCommon(
  ctx: Context,
  view: LogView,
  paths: string[],
  repository?: string,
): Promise<FilesWithCommon> {
  if (repository === undefined && ctx.isolation) {
    throw new AdrienError('INVALID_INPUT', 'Give `repository`, the address of the git remote of the code.');
  }
  const at = repository === undefined ? ctx : await contextInRepository(ctx, repository, paths);
  const read = await readCommon(ctx);
  const common = read && 'common' in read ? read.common : null;
  const commonNotes: string[] = [];
  if (common) {
    const commonBase = unverifiedBaseNote(common.view);
    if (commonBase) commonNotes.push(`In the common log "${common.name}": ${commonBase}`);
  }
  const unreadable = commonUnreadableNote(read);
  if (unreadable) commonNotes.push(unreadable);
  const ownBase = unverifiedBaseNote(view);
  return {
    files: adrsForFiles(at, view, paths, common),
    notes: ownBase ? [ownBase] : [],
    commonNotes,
  };
}
