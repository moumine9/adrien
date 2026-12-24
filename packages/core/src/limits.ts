import { AdrienError } from './errors.ts';

/**
 * How much of one customer's log a hosted server reads into memory (ADR-0040): they share it. Self-hosted there is no
 * limit, since the operator owns the log.
 */
export interface LogLimits {
  /** One file, in bytes. */
  file: number;
  /** All the ADR files of one version of the log, in bytes. */
  log: number;
  /** What git may print to list the files of the log, in bytes. */
  listing: number;
}

const MB = 1024 * 1024;

export const HOSTED_LIMITS: LogLimits = { file: MB, log: 32 * MB, listing: 8 * MB };

export const tooLarge = (why: string) => new AdrienError('CONFIG_INVALID', `This log cannot be served: ${why}.`);

/** Refuses files that are too large, from their sizes, before any is read. */
export function assertWithin(files: ReadonlyArray<{ path: string; size: number }>, limits?: LogLimits): void {
  if (!limits) return;
  let total = 0;
  for (const { path, size } of files) {
    if (size > limits.file) throw tooLarge(`${path} is over ${limits.file / MB} MB`);
    total += size;
  }
  if (total > limits.log) throw tooLarge(`its files are over ${limits.log / MB} MB together`);
}
