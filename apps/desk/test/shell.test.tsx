import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ level: 'money' as 'look' | 'paperwork' | 'money' }));
vi.mock('../src/session.tsx', () => ({
  SessionProvider: ({ children }: { children: React.ReactNode }) => children,
  useSession: () => ({
    companies: [{ company_id: 'c1', name: 'Henderson Builders' }],
    company: { company_id: 'c1', name: 'Henderson Builders', level: session.level },
    choose: () => {},
    signOut: () => {},
  }),
  useCtx: () => () => ({}),
}));
vi.mock('../src/review/ReviewPage.tsx', () => ({ ReviewPage: () => <h1>Review page</h1> }));
vi.mock('../src/billing/DocumentsPage.tsx', () => ({ DocumentsPage: () => <h1>Documents page</h1> }));
vi.mock('../src/billing/DocumentPage.tsx', () => ({ DocumentPage: () => <h1>Document page</h1> }));

const { SCREENS } = await import('../src/screens.ts');
const { Shell, App } = await import('../src/shell.tsx');
const { screenHash } = await import('../src/server.ts');
const { Field } = await import('../src/ui/Field.tsx');
const { Search } = await import('../src/ui/Search.tsx');
const { Page } = await import('../src/ui/Page.tsx');

const server = { url: 'http://localhost:54321', key: 'k', host: 'localhost:54321' };
const base = '#/s/localhost%3A54321/k';

afterEach(() => {
  vi.useRealTimers();
  session.level = 'money';
});

describe('menu', () => {
  it('links every screen and marks the current one', () => {
    location.hash = `${base}/review`;
    render(<Shell server={server} screen="review"><p /></Shell>);
    for (const s of SCREENS) {
      expect(screen.getByRole('link', { name: s.label }).getAttribute('href')).toBe(screenHash(s.key));
    }
    expect(screen.getByRole('link', { name: 'Review' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Invoices and reports' }).getAttribute('aria-current')).toBeNull();
  });

  it('highlights an entry for its other screens', () => {
    location.hash = `${base}/invoice/i1`;
    render(<Shell server={server} screen="invoice"><p /></Shell>);
    expect(screen.getByRole('link', { name: 'Invoices and reports' }).getAttribute('aria-current')).toBe('page');
  });

  it('shows an unknown screen key as the review page', () => {
    location.hash = `${base}/nowhere`;
    vi.stubGlobal('fetch', vi.fn());
    render(<App />);
    return screen.findByRole('heading', { name: 'Review page' });
  });

  it('is a keyboard-reachable details menu at phone width', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
    try {
      location.hash = `${base}/review`;
      render(<Shell server={server} screen="review"><p /></Shell>);
      const summary = screen.getByText('Menu', { selector: 'summary' });
      const details = summary.closest('details')!;
      expect(details.open).toBe(false);
      summary.focus();
      expect(document.activeElement).toBe(summary);
      // Enter on a focused summary is a click in a browser; jsdom's keyboard doesn't synthesize it.
      await userEvent.click(summary);
      expect(details.open).toBe(true);
      expect(details.contains(screen.getByRole('link', { name: 'Review' }))).toBe(true);
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('Search', () => {
  it('reports once, 250 ms after the last keystroke', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    function Host() {
      const [v, setV] = useState('');
      return <Search label="Find" value={v} onChange={(x) => { onChange(x); setV(x); }} />;
    }
    render(<Host />);
    const box = screen.getByLabelText('Find');
    fireEvent.change(box, { target: { value: 'k' } });
    act(() => void vi.advanceTimersByTime(200));
    fireEvent.change(box, { target: { value: 'ki' } });
    act(() => void vi.advanceTimersByTime(249));
    expect(onChange).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('ki');
  });
});

describe('Field and Page', () => {
  it('ties the label to its input', () => {
    render(<Field label="Name" hint="As printed"><input /></Field>);
    expect(screen.getByLabelText('Name')).toBeInstanceOf(HTMLInputElement);
  });
  it('has the one h1', () => {
    render(<Page title="Jobs" aside={<button>New</button>}><p>x</p></Page>);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});
