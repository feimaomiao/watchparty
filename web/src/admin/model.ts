// What /admin does: what is typed, Save, and the questions it asks. The components (app.tsx) draw what is in the store.
import { thrown } from '../shared/errors.ts';
import { parseJson } from '../shared/json.ts';
import { flag, number, shape, text } from '../shared/shape.ts';
import { createStore, type Store } from '../ui/store.ts';
import { adminPath, here } from './path.ts';
import type { Session } from './session.ts';
import {
  changedPages,
  drafted,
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

/** A line that says how something went. */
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
  /** The field the last save was refused for: a new object each time, so that each time it gets the focus. */
  readonly refused: { readonly el: FieldId } | null;
  readonly saving: boolean;
  /** Beside every Save: why it wasn't saved. */
  readonly note: string;
  readonly signedOut: boolean;
  /** What this browser found at the Jellyfin address. */
  readonly jellyfin: Line | null;
  readonly refreshing: boolean;
  readonly refreshed: Line | null;
  readonly toast: { readonly text: string; readonly on: boolean };
}

export interface Admin {
  /** The settings as the page came with them. */
  readonly first: Settings;
  readonly store: Pick<Store<State>, 'get' | 'subscribe'>;
  readonly type: (id: TextId, value: string) => void;
  readonly tick: (id: FlagId, on: boolean) => void;
  readonly typeSecret: (id: SecretId, value: string) => void;
  readonly clearSecret: (id: SecretId) => void;
  readonly save: () => Promise<void>;
  readonly refreshEmotes: () => Promise<void>;
  readonly unsaved: () => ReadonlySet<Page>;
}

const readJellyfin = shape({ Id: text }, { ServerName: text });
const readSaved = shape({}, { error: text, secrets: shape({}, secretFlags) });
const readRefreshed = shape({}, { ok: flag, changed: flag, emoteRev: number, count: number });

/** `show`: puts a page on the screen, for a field on it that was refused. */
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
  const typed = () => payload(store.get().draft, store.get().secrets);

  /** What was wrong with a field goes once it is edited. */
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

  /** The lines the server writes, again: after a save, and once it has asked 7TV. */
  async function refreshStatus() {
    try {
      const r = await session.fetch(here(), { cache: 'no-store' });
      if (!r.ok) return;
      const now = pageData(new DOMParser().parseFromString(await r.text(), 'text/html'));
      if (now) store.set({ status: now.status });
    } catch {} // (the ones there stay)
  }

  /**
   * The Jellyfin address, asked from this browser as viewers' browsers will ask it: its server Id goes with the save, so
   * the server can tell the same Jellyfin when it has to find its own way to it. undefined: this browser can't say,
   * and the Id that is saved stays (an address no browser checked can't take it away).
   */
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

  /** What was sent is saved now; what was typed since then isn't. */
  function kept(sent: Payload, answer: ReturnType<typeof readSaved>) {
    const now = typed(),
      typedNow = store.get().secrets,
      fresh = secretsOf(answer?.secrets ?? {});
    const after = (id: SecretId) => (now[id] === sent[id] ? fresh[id] : { ...typedNow[id], kept: fresh[id].kept });
    store.set({
      secrets: {
        adminPassword: after('adminPassword'),
        klipyKey: after('klipyKey'),
        turnKeyToken: after('turnKeyToken'),
        turnSecret: after('turnSecret'),
        ntfyToken: after('ntfyToken')
      },
      saved: {
        ...sent,
        adminPassword: undefined,
        klipyKey: undefined,
        turnKeyToken: undefined,
        turnSecret: undefined,
        ntfyToken: undefined
      }
    });
    toast('Settings saved.');
    void refreshStatus();
  }

  async function send() {
    const sent = typed();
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
    // it ended and could not be renewed (a typed one, or no administrator any more): what is typed here stays, and
    // signing in again in another tab makes Save work in this one
    if (r.status === 401) return store.set({ signedOut: true });
    const answer = readSaved(parseJson(await r.text().catch(() => '')));
    if (r.ok && answer) return kept(sent, answer);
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
    },
    unsaved: () => changedPages(typed(), store.get().saved)
  };
}
