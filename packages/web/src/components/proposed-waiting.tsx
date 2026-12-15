import type { AdrListRow } from '@adrien/api/contract';
import { Link } from 'react-router';
import { EMPTY_FILTERS } from '@/lib/filters.ts';
import { useAdrs } from '@/lib/queries.ts';
import { useWorkspacePath } from '@/lib/workspace.ts';

const DAY = 24 * 3600 * 1000;

/** "has not changed for 3 days", or "changed today". */
function unchangedFor(iso: string, now: number): string {
  const days = Math.floor((now - new Date(iso).getTime()) / DAY);
  return days < 1 ? 'changed today' : `has not changed for ${days} ${days === 1 ? 'day' : 'days'}`;
}

/**
 * The proposal that has gone longest without a change, among those whose time is known. Times are compared as instants:
 * a commit date keeps its author's offset and a file's mtime is in UTC, so their text does not sort by time.
 */
function oldestOf(rows: AdrListRow[]): (AdrListRow & { modifiedAt: string }) | null {
  let oldest: (AdrListRow & { modifiedAt: string }) | null = null;
  for (const row of rows) {
    if (row.modifiedAt && (!oldest || Date.parse(row.modifiedAt) < Date.parse(oldest.modifiedAt)))
      oldest = { ...row, modifiedAt: row.modifiedAt };
  }
  return oldest;
}

/**
 * The decisions still proposed on the default branch. `adrien check` does not report them, since a proposal is a normal
 * state, but a reader of the log's health should see the ones nobody has approved yet: they bind nothing.
 */
export function ProposedWaiting() {
  const wp = useWorkspacePath();
  const { data } = useAdrs({ ...EMPTY_FILTERS, status: ['proposed'] });
  const waiting = (data?.results ?? []).filter((r) => r.layer === 'base' && r.status === 'proposed');
  if (waiting.length === 0) return null;

  const oldest = oldestOf(waiting);
  const now = Date.now();
  const single = waiting.length === 1 ? waiting[0] : undefined;

  return (
    <section aria-labelledby="proposed-waiting" className="space-y-4 panel p-5 shadow-shadow">
      <h2 id="proposed-waiting" className="text-xl">
        Waiting for approval <span className="tabular-nums">({waiting.length})</span>
      </h2>
      <p className="max-w-[80ch]">
        {single
          ? `${single.id} is still proposed: it binds nothing until it is accepted.`
          : `${waiting.length} decisions are still proposed: they bind nothing until they are accepted.`}{' '}
        {oldest &&
          (single
            ? `It ${unchangedFor(oldest.modifiedAt, now)}.`
            : `The oldest, ${oldest.id}, ${unchangedFor(oldest.modifiedAt, now)}.`)}
      </p>
      <p className="text-muted-foreground">
        Approving one is a merge: run <code className="font-mono">adrien accept &lt;id&gt;</code>, then merge that
        change into the default branch.
      </p>
      <Link to={{ pathname: wp('/'), search: '?status=proposed' }} className="inline-block font-heading link-underline">
        See the proposed decisions
      </Link>
    </section>
  );
}
