import { Info } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ErrorState } from '@/components/error-state.tsx';
import { FileResult } from '@/components/file-result.tsx';
import { LoadingBlocks, PageHeader } from '@/components/states.tsx';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { parsePaths } from '@/lib/filters.ts';
import { useFor, useMeta } from '@/lib/queries.ts';

/**
 * The folders of the components the server can look files up in, in the config's order. A component of another repo
 * is left out, since a path into it finds nothing here; a component with no folder has none to offer.
 */
export function componentRoots(
  components: Record<string, { root?: string }> = {},
  lookedUp: readonly string[] = [],
): string[] {
  const roots = Object.entries(components)
    .filter(([id]) => lookedUp.includes(id))
    .map(([, c]) => (c.root ?? '').replace(/\/+$/, ''));
  return [...new Set(roots)].filter(Boolean);
}

/** One button per component folder: a reader who does not know how paths are written starts from one of them. */
function ComponentFolders({ roots, onPick }: { roots: string[]; onPick: (root: string) => void }) {
  if (roots.length === 0) return null;
  return (
    <fieldset className="space-y-2">
      <legend className="text-muted-foreground">Start a path in a component</legend>
      <div className="flex flex-wrap gap-2">
        {roots.map((root) => (
          <Button
            key={root}
            type="button"
            variant="neutral"
            size="sm"
            className="font-mono"
            onClick={() => onPick(root)}
          >
            {root}/
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

export function FilesView() {
  const [params, setParams] = useSearchParams();
  const paths = useMemo(() => parsePaths(params.getAll('path').join('\n')), [params]);
  const [draft, setDraft] = useState(paths.join('\n'));
  const fieldId = useId();
  const helpId = useId();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const result = useFor(paths);
  const meta = useMeta();
  const roots = useMemo(() => componentRoots(meta.data?.components, meta.data?.codeComponents), [meta.data]);
  const placeholder =
    roots.length > 0
      ? roots
          .slice(0, 2)
          .map((r) => `${r}/…`)
          .join('\n')
      : 'src/index.ts';

  const startPath = (root: string) => {
    const next = `${draft === '' || draft.endsWith('\n') ? draft : `${draft}\n`}${root}/`;
    setDraft(next);
    const field = fieldRef.current;
    if (!field) return;
    field.focus();
    // After React writes the new value, put the caret at its end, where the reader goes on typing.
    requestAnimationFrame(() => field.setSelectionRange(next.length, next.length));
  };

  useEffect(() => {
    setDraft(paths.join('\n'));
  }, [paths]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setParams(new URLSearchParams(parsePaths(draft).map((p) => ['path', p])));
  };

  const notes = result.data?.notes ?? [];
  const commonNotes = result.data?.common_notes ?? [];

  return (
    <div className="space-y-8">
      <title>Files | Adrien</title>
      <PageHeader title="Which decisions govern these files?">
        The decisions that apply to each file, binding ones first, with the rule to check the code against.
      </PageHeader>

      <form onSubmit={submit} className="max-w-3xl space-y-4">
        <label htmlFor={fieldId} className="block font-heading">
          File paths
        </label>
        <p id={helpId} className="text-muted-foreground">
          One per line, relative to the folder where <code className="font-mono">adrien serve</code> was started.
        </p>
        <ComponentFolders roots={roots} onPick={startPath} />
        <Textarea
          ref={fieldRef}
          id={fieldId}
          aria-describedby={helpId}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
          }}
          rows={4}
          spellCheck={false}
          placeholder={placeholder}
          className="min-h-28 font-mono text-[0.9375rem]"
        />
        <Button type="submit" size="lg" className="px-6 font-heading" disabled={parsePaths(draft).length === 0}>
          Find decisions
        </Button>
      </form>

      {paths.length > 0 &&
        (result.isPending ? (
          <LoadingBlocks label="Looking up the decisions" count={2} />
        ) : result.isError ? (
          <ErrorState title="Could not look up these files" error={result.error} onRetry={() => result.refetch()} />
        ) : (
          <div className="space-y-6">
            {notes.length + commonNotes.length > 0 && (
              <Alert className="bg-caution text-ink">
                <Info aria-hidden />
                <AlertTitle>Binding is not verified</AlertTitle>
                <AlertDescription>
                  {[...notes, ...commonNotes].map((n) => (
                    <p key={n}>{n}</p>
                  ))}
                </AlertDescription>
              </Alert>
            )}
            {result.data.files.map((f) => (
              <FileResult key={f.file} entry={f} hasNotes={notes.length > 0} hasCommonNotes={commonNotes.length > 0} />
            ))}
          </div>
        ))}
    </div>
  );
}
