import { screen, waitFor, within } from '@testing-library/react';
import { failingFetch, hangingFetch, jsonResponse, overrideFetch, renderApp } from '@/test/render.tsx';

const location = () => screen.getByTestId('location').textContent;

describe('Health view', () => {
  it('shows a skeleton while checking', async () => {
    renderApp('/check', { fetch: hangingFetch });
    expect(await screen.findByRole('status', { name: 'Checking the log' })).toBeInTheDocument();
  });

  it('groups the diagnostics by severity', async () => {
    renderApp('/check');
    expect(await screen.findByText('2 errors, 3 warnings')).toBeInTheDocument();
    const errors = screen.getByRole('region', { name: 'Errors (2)' });
    expect(within(errors).getByText('broken-link')).toBeInTheDocument();
    expect(within(errors).getByRole('link', { name: 'ADR-0008' })).toHaveAttribute('href', '/adr/ADR-0008');
    expect(screen.getByRole('region', { name: 'Warnings (3)' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Notes (1)' })).toBeInTheDocument();
    expect(screen.queryByText('markdown')).toBeNull();
  });

  it('adds the style warnings with the toggle, through the URL', async () => {
    const { user, calls } = renderApp('/check');
    await screen.findByText('2 errors, 3 warnings');
    await user.click(screen.getByRole('switch', { name: 'Include style warnings' }));
    await waitFor(() => expect(location()).toBe('/check?lint=1'));
    expect(await screen.findByText('2 errors, 5 warnings')).toBeInTheDocument();
    expect(calls).toContain('/api/check?lint=1');
    expect(screen.getByText('markdown')).toBeInTheDocument();
  });

  it('has an empty state', async () => {
    renderApp('/check', { variant: 'empty' });
    expect(await screen.findByText('Nothing to report')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Waiting for approval/ })).toBeNull();
  });

  it('counts the decisions still proposed on the default branch, and links to them', async () => {
    const { calls } = renderApp('/check');
    const waiting = await screen.findByRole('region', { name: 'Waiting for approval (2)' });
    expect(within(waiting).getByText(/bind nothing until they are accepted/)).toBeInTheDocument();
    expect(within(waiting).getByText(/The oldest, ADR-00(08|12), has not changed for \d+ days?/)).toBeInTheDocument();
    expect(within(waiting).getByRole('link', { name: 'See the proposed decisions' })).toHaveAttribute(
      'href',
      '/?status=proposed',
    );
    expect(calls).toContain('/api/adrs?status=proposed');
  });

  it('says it once when a single decision is proposed', async () => {
    const rows = [
      {
        id: 'ADR-0001',
        title: 'One',
        status: 'proposed',
        tags: [],
        components: [],
        review_rule: null,
        layer: 'base',
        pending_kind: null,
        path: 'ADR-0001.md',
        revision: 'abc',
        modifiedAt: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
      },
      // A proposal that exists only in this checkout is not waiting on the default branch.
      {
        id: 'ADR-0002',
        title: 'Two',
        status: 'proposed',
        tags: [],
        components: [],
        review_rule: null,
        layer: 'pending',
        pending_kind: 'added',
        path: 'ADR-0002.md',
        revision: null,
        modifiedAt: null,
      },
    ];
    renderApp('/check', {
      fetch: overrideFetch((url) => (url.pathname === '/api/adrs' ? jsonResponse({ results: rows }) : undefined)),
    });
    const waiting = await screen.findByRole('region', { name: 'Waiting for approval (1)' });
    expect(
      within(waiting).getByText(/ADR-0001 is still proposed: it binds nothing until it is accepted/),
    ).toBeInTheDocument();
    expect(within(waiting).getByText(/has not changed for 3 days/)).toBeInTheDocument();
  });

  it('finds the oldest proposal by time, whatever the offset its date is written with', async () => {
    const row = (id: string, modifiedAt: string) => ({
      id,
      title: id,
      status: 'proposed',
      tags: [],
      components: [],
      review_rule: null,
      layer: 'base',
      pending_kind: null,
      path: `${id}.md`,
      revision: 'abc',
      modifiedAt,
    });
    // As text the first sorts earlier, but it is 04:00 UTC on the 11th: the second, at 02:00 UTC, is older.
    const rows = [row('ADR-0001', '2026-12-10T23:00:00-05:00'), row('ADR-0002', '2026-12-11T02:00:00Z')];
    renderApp('/check', {
      fetch: overrideFetch((url) => (url.pathname === '/api/adrs' ? jsonResponse({ results: rows }) : undefined)),
    });
    const waiting = await screen.findByRole('region', { name: 'Waiting for approval (2)' });
    expect(within(waiting).getByText(/The oldest, ADR-0002,/)).toBeInTheDocument();
  });

  it('shows the API error message', async () => {
    renderApp('/check', { fetch: failingFetch(500, 'INTERNAL', 'check crashed') });
    expect(await screen.findByText('check crashed')).toBeInTheDocument();
  });
});

describe('Unknown routes', () => {
  it('shows a not-found page with a way back', async () => {
    renderApp('/nowhere');
    expect(await screen.findByText('No page here')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the decisions' })).toHaveAttribute('href', '/');
  });
});

describe('Layout', () => {
  it('shows the base ref and switches theme', async () => {
    const { user } = renderApp('/check');
    expect(await screen.findByText('origin/main')).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /Use the (dark|light) theme/ });
    const wasDark = document.documentElement.classList.contains('dark');
    await user.click(toggle);
    expect(document.documentElement.classList.contains('dark')).toBe(!wasDark);
    expect(screen.getByRole('link', { name: 'Health', current: 'page' })).toBeInTheDocument();
  });
});
