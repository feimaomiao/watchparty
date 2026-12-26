import { thrown } from '../shared/errors.ts';
import { parseJson } from '../shared/json.ts';
import { flag, number, shape, text } from '../shared/shape.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { adminPath, here } from './path.ts';
import type { Session } from './session.ts';
import {
  changedPages,
  drafted,
  eachSecret,
  pageData,
  payload,
  refusal,
  secretFlags,
  secretsOf,
  type AdminPage,
  type Draft,
  type FieldId,
  type FlagId,
  type Page,
  type Payload,
  type SecretId,
  type Secrets,
  type Settings,
  type Status,
  type TextId
} from './settings.ts';

export interface Line {
  readonly text: string;
  readonly tone?: 'ok' | 'bad';
}

export interface State {
  readonly draft: Draft;
  readonly secrets: Secrets;
  readonly saved: Payload;
  readonly status: Status;
  readonly errors: ReadonlyMap<FieldId, string>;
  readonly refused: { readonly el: FieldId } | null;
  readonly saving: boolean;
  readonly note: string;
  readonly signedOut: boolean;
  readonly jellyfin: Line | null;
  readonly refreshing: boolean;
  readonly refreshed: Line | null;
  readonly toast: { readonly text: string; readonly on: boolean };
}

export const unsaved = ({ draft, secrets, saved }: State): ReadonlySet<Page> =>
  changedPages(payload(draft, secrets), saved);

export interface Admin {
  readonly first: Settings;
  readonly store: Readable<State>;
  readonly type: (id: TextId, value: string) => void;
  readonly tick: (id: FlagId, on: boolean) => void;
  readonly typeSecret: (id: SecretId, value: string) => void;
  readonly clearSecret: (id: SecretId) => void;
  readonly save: () => Promise<void>;
  readonly refreshEmotes: () => Promise<void>;
}

const readJellyfin = shape({ Id: text }, { ServerName: text });
const readSaved = shape({}, { error: text, secrets: shape({}, secretFlags) });
const readRefreshed = shape({}, { ok: flag, changed: flag, emoteRev: number, count: number });

export function createAdmin(page: AdminPage, session: Session, show: (page: Page) => void): Admin {
  const draft = drafted(page.settings),
    secrets = secretsOf(page.kept);
  const store = createStore<State>({
    draft,
    secrets,
    saved: payload(draft, secrets),
    status: page.status,
    errors: new Map(),
    refused: null,
    saving: false,
    note: '',
    signedOut: false,
    jellyfin: null,
    refreshing: false,
    refreshed: null,
    toast: { text: '', on: false }
  });

  function without(id: FieldId): ReadonlyMap<FieldId, string> {
    const { errors } = store.get();
    return errors.has(id) ? new Map([...errors].filter(([k]) => k !== id)) : errors;
  }
  function secret(id: SecretId, change: Partial<Secrets[SecretId]>) {
    const all: Record<SecretId, Secrets[SecretId]> = { ...store.get().secrets };
    all[id] = { ...all[id], ...change };
    store.set({ secrets: all, errors: without(id) });
  }

  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function toast(said: string) {
    store.set({ toast: { text: said, on: true } });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => store.set({ toast: { text: said, on: false } }), 3300);
  }

  async function refreshStatus() {
    try {
      const r = await session.fetch(here(), { cache: 'no-store' });
      if (!r.ok) return;
      const now = pageData(new DOMParser().parseFromString(await r.text(), 'text/html'));
      if (now) store.set({ status: now.status });
    } catch {}
  }

  async function jellyfinFromHere(url: string): Promise<string | undefined> {
    store.set({ jellyfin: url ? { text: `Asking Jellyfin at ${url} from this browser…` } : null });
    if (!url) return '';
    try {
      const at = url.replace(/\/+$/, '') + '/System/Info/Public';
      const r = await fetch(at, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const info = readJellyfin(await r.json());
      if (!info) throw new Error('not a Jellyfin');
      store.set({
        jellyfin: { text: `This browser reaches Jellyfin “${info.ServerName || info.Id}” there.`, tone: 'ok' }
      });
      return info.Id.toLowerCase().replace(/-/g, '');
    } catch (e) {
      const { name, message } = thrown(e);
      const why = /^(Timeout|Abort)Error$/.test(name) ? 'no answer' : message || 'blocked';
      store.set({
        jellyfin: { text: `This browser can't reach Jellyfin there (${why}): viewers' browsers need to.`, tone: 'bad' }
      });
      return undefined;
    }
  }

  function refuse(said: string) {
    const about = refusal(said);
    if (!about) return store.set({ note: "Couldn't save: " + said });
    show(about.page);
    store.set({
      errors: new Map([[about.el, about.text]]),
      note: 'Not saved: ' + about.text,
      refused: { el: about.el }
    });
  }

  function kept(draft: Draft, sent: Payload, answer: ReturnType<typeof readSaved>) {
    const { secrets } = store.get(),
      now = payload(store.get().draft, secrets),
      fresh = secretsOf(answer?.secrets ?? {});
    store.set({
      secrets: eachSecret(id => (now[id] === sent[id] ? fresh[id] : { ...secrets[id], kept: fresh[id].kept })),
      saved: payload(draft, fresh)
    });
    toast('Settings saved.');
    void refreshStatus();
  }

  async function send() {
    const { draft, secrets } = store.get(),
      sent = payload(draft, secrets);
    const moved = sent.jellyfinPublicUrl !== store.get().saved.jellyfinPublicUrl;
    const jellyfinId = moved ? await jellyfinFromHere(sent.jellyfinPublicUrl) : undefined;
    let r: Response;
    try {
      r = await session.fetch(here(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...sent, jellyfinId })
      });
    } catch {
      return refuse('the server could not be reached');
    }
    if (r.status === 401) return store.set({ signedOut: true });
    const answer = readSaved(parseJson(await r.text().catch(() => '')));
    if (r.ok && answer) return kept(draft, sent, answer);
    refuse(answer ? answer.error || 'failed' : 'the server answered ' + r.status);
  }

  return {
    first: page.settings,
    store,
    type(id, value) {
      const now = { ...store.get().draft };
      now[id] = value;
      store.set({ draft: now, errors: without(id) });
    },
    tick(id, on) {
      const now = { ...store.get().draft };
      now[id] = on;
      store.set({ draft: now, errors: without(id) });
    },
    typeSecret: (id, value) => secret(id, { typed: value }),
    clearSecret: id => secret(id, { typed: '', cleared: true }),
    async save() {
      if (store.get().saving) return;
      store.set({ saving: true, errors: new Map(), note: '', signedOut: false });
      try {
        await send();
      } finally {
        store.set({ saving: false });
      }
    },
    async refreshEmotes() {
      if (store.get().refreshing) return;
      store.set({ refreshing: true, refreshed: { text: 'Asking 7TV…' } });
      const failed: Line = { text: 'Refresh failed.', tone: 'bad' };
      try {
        const r = await session.fetch(adminPath() + '/refresh-emotes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        const j = readRefreshed(await r.json());
        const said = j?.changed
          ? `Updated to rev ${j.emoteRev}: ${j.count} emotes. Viewers already have them.`
          : `${j?.count} emotes, unchanged.`;
        store.set({ refreshed: j?.ok ? { text: said, tone: 'ok' } : failed });
        void refreshStatus();
      } catch {
        store.set({ refreshed: failed });
      } finally {
        store.set({ refreshing: false });
      }
    }
  };
}
