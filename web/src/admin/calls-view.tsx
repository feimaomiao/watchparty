// The Dashboard's calls.
import { cn } from 'cn';
import type { ReactNode } from 'react';
import type { Readable } from '../ui/store.ts';
import { useStore } from '../ui/use-store.ts';
import {
  eventsTable,
  layoutsTable,
  pairsTable,
  recentTable,
  rosterTable,
  running,
  type Cell,
  type Table,
  type Tone
} from './calls.ts';
import type { CallsState } from './watch-calls.ts';

const TONES: Readonly<Record<Tone | 'dim', string>> = {
  ok: 'text-live',
  warn: 'text-warn',
  bad: 'text-alert',
  dim: 'text-dim'
};

function Said({ tone, children }: { tone?: Tone | 'dim'; children: ReactNode }) {
  return (
    <p data-tone={tone} className={cn('mt-1.5 mb-3.5', tone && TONES[tone])}>
      {children}
    </p>
  );
}
const Part = ({ children }: { children: ReactNode }) => (
  <h3 className="mt-[1.4em] mb-[.5em] text-[16px] font-medium text-ink/87">{children}</h3>
);

const said = (c: Cell) => (c === null ? '—' : typeof c === 'object' ? c.t : c);

function CallTable({ name, table: { head, rows } }: { name: string; table: Table }) {
  const cell = 'border-0 border-b border-solid border-line px-2.5 py-2 text-left whitespace-nowrap';
  return (
    <div className="mt-1.5 mb-3.5 overflow-x-auto rounded-[4px] bg-elev">
      <table aria-label={name} className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {head.map(h => (
              <th key={h} scope="col" className={cn(cell, 'font-medium text-dim')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>:last-child>*]:border-b-0">
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, k) => {
                const tone = c !== null && typeof c === 'object' ? c.tone : undefined;
                return (
                  <td key={k} data-tone={tone} className={cn(cell, tone && TONES[tone])}>
                    {said(c)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CallsView({ store }: { store: Readable<CallsState> }) {
  const { calls: j, failed } = useStore(store, s => s);
  if (failed) return <Said tone="bad">Could not load call data ({failed}).</Said>;
  if (!j) return <span className="text-dim">Loading…</span>;
  return (
    <>
      {j.writeFailing && <Said tone="bad">telemetry.jsonl is not writable: history will not survive a restart.</Said>}
      <Part>Now</Part>
      {!j.live.length && <Said tone="dim">No call right now.</Said>}
      {j.live.map((s, i) => (
        <div key={i}>
          <Said>{running(s)}</Said>
          <CallTable name="In the call" table={rosterTable(s)} />
          {s.pairs.length ? (
            <CallTable name="Connections" table={pairsTable(s, j.now)} />
          ) : (
            <Said tone="dim">No connection stats yet (the first report comes 30 s into the call).</Said>
          )}
        </div>
      ))}
      <Part>Recent calls</Part>
      {j.recent.length ? <CallTable name="Recent calls" table={recentTable(j)} /> : <Said tone="dim">None yet.</Said>}
      <Part>Layouts in use</Part>
      {j.layoutUsage.length ? (
        <CallTable name="Layouts in use" table={layoutsTable(j)} />
      ) : (
        <Said tone="dim">No reports yet.</Said>
      )}
      <Part>Events</Part>
      {j.events.length ? <CallTable name="Events" table={eventsTable(j)} /> : <Said tone="dim">None.</Said>}
    </>
  );
}
