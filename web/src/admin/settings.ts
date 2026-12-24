// The settings: how they come in this page (watchparty/admin.py render_admin), what is typed for them, and what a save
// sends. Nothing here is on the screen.
import { parseJson } from '../shared/json.ts';
import { flag, listOf, number, shape, text, type Shaped } from '../shared/shape.ts';

export const PAGES = ['dashboard', 'general', 'jellyfin', 'rooms', 'chat', 'calls', 'notify', 'advanced'] as const;
export type Page = (typeof PAGES)[number];
export const isPage = (x: string): x is Page => PAGES.some(p => p === x);

const readSettings = shape(
  {
    instanceName: text,
    reactionSet: listOf(text),
    sevenTv: shape({ enabled: flag, setIds: listOf(text) }, {}),
    historySize: number,
    callStun: listOf(text),
    relayProbe: flag,
    partyCopies: flag,
    roomGraceMin: number,
    copyCacheGb: number,
    copyCacheDays: number,
    jellyfinPublicUrl: text,
    jellyfinServerUrl: text,
    jellyfinAuth: flag,
    emotePollMin: number,
    turnKeyId: text,
    turnUrls: listOf(text),
    turnTtlS: number,
    turnForce: flag,
    ntfyUrl: text,
    ntfyTopic: text,
    clientIpHeader: text,
    ffmpeg: text
  },
  {}
);
/** The secrets: of each, whether one is kept. */
export const secretFlags = {
  adminPassword: flag,
  klipyKey: flag,
  turnKeyToken: flag,
  turnSecret: flag,
  ntfyToken: flag
} as const;
const readKept = shape(secretFlags, {});
const readStatus = shape({ emotes: text, calls: text, jellyfin: text }, {});
const readPage = shape({ settings: readSettings, kept: readKept, status: readStatus }, {});

export type Settings = Shaped<typeof readSettings>;
export type Kept = Shaped<typeof readKept>;
export type SecretId = keyof Kept;
/** The lines the server writes: the emotes it has, how callers connect, where it reaches Jellyfin. */
export type Status = Shaped<typeof readStatus>;
export type AdminPage = Shaped<typeof readPage>;

/** What the server put in the page; also one that was asked for again. */
export const pageData = (doc: Document): AdminPage | undefined =>
  readPage(parseJson(doc.getElementById('adminData')?.textContent));

/** What is in the fields, by their ids. As typed: a number can be half of one. */
export interface Draft {
  instanceName: string;
  reactionSet: string;
  sevenEnabled: boolean;
  sevenSetIds: string;
  historySize: string;
  callStun: string;
  relayProbe: boolean;
  partyCopies: boolean;
  roomGraceMin: string;
  copyCacheGb: string;
  copyCacheDays: string;
  jellyfinPublicUrl: string;
  jellyfinServerUrl: string;
  jellyfinAuth: boolean;
  emotePollMin: string;
  turnKeyId: string;
  turnUrls: string;
  turnTtlS: string;
  turnForce: boolean;
  ntfyUrl: string;
  ntfyTopic: string;
  clientIpHeader: string;
}
type IdsOf<T> = { [K in keyof Draft]: Draft[K] extends T ? K : never }[keyof Draft];
export type TextId = IdsOf<string>;
export type FlagId = IdsOf<boolean>;
export type FieldId = keyof Draft | SecretId;

export const drafted = (s: Settings): Draft => ({
  instanceName: s.instanceName,
  reactionSet: s.reactionSet.join(' '),
  sevenEnabled: s.sevenTv.enabled,
  sevenSetIds: s.sevenTv.setIds.join('\n'),
  historySize: String(s.historySize),
  callStun: s.callStun.join('\n'),
  relayProbe: s.relayProbe,
  partyCopies: s.partyCopies,
  roomGraceMin: String(s.roomGraceMin),
  copyCacheGb: String(s.copyCacheGb),
  copyCacheDays: String(s.copyCacheDays),
  jellyfinPublicUrl: s.jellyfinPublicUrl,
  jellyfinServerUrl: s.jellyfinServerUrl,
  jellyfinAuth: s.jellyfinAuth,
  emotePollMin: String(s.emotePollMin),
  turnKeyId: s.turnKeyId,
  turnUrls: s.turnUrls.join('\n'),
  turnTtlS: String(s.turnTtlS),
  turnForce: s.turnForce,
  ntfyUrl: s.ntfyUrl,
  ntfyTopic: s.ntfyTopic,
  clientIpHeader: s.clientIpHeader
});

/**
 * A secret is never shown back: its field is empty while one is kept. It is sent only when typed (a new one) or
 * cleared (''); left alone, the server keeps what it has.
 */
export interface Secret {
  readonly kept: boolean;
  readonly cleared: boolean;
  readonly typed: string;
}
export type Secrets = Readonly<Record<SecretId, Secret>>;

const untouched = (kept: boolean): Secret => ({ kept, cleared: false, typed: '' });
/** All of them, each made by `of`. */
export const eachSecret = (of: (id: SecretId) => Secret): Secrets => ({
  adminPassword: of('adminPassword'),
  klipyKey: of('klipyKey'),
  turnKeyToken: of('turnKeyToken'),
  turnSecret: of('turnSecret'),
  ntfyToken: of('ntfyToken')
});
export const secretsOf = (kept: Partial<Kept>): Secrets => eachSecret(id => untouched(!!kept[id]));
const sent = (s: Secret): string | undefined => s.typed || (s.cleared ? '' : undefined);

export const words = (typed: string): string[] => typed.trim().split(/\s+/).filter(Boolean);
const lines = (typed: string): string[] =>
  typed
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean);
/** (what is no number is null in JSON, and the server says so) */
const whole = (typed: string): number => parseInt(typed, 10);
const size = (typed: string): number | null => (typed.trim() === '' ? null : Number(typed));

/** What a save sends: every setting, by the name the server knows it by. */
export const payload = (d: Draft, s: Secrets) => ({
  instanceName: d.instanceName,
  reactionSet: words(d.reactionSet),
  sevenTv: { enabled: d.sevenEnabled, setIds: lines(d.sevenSetIds) },
  historySize: whole(d.historySize),
  callStun: lines(d.callStun),
  relayProbe: d.relayProbe,
  partyCopies: d.partyCopies,
  roomGraceMin: whole(d.roomGraceMin),
  copyCacheGb: size(d.copyCacheGb),
  copyCacheDays: size(d.copyCacheDays),
  jellyfinPublicUrl: d.jellyfinPublicUrl.trim(),
  jellyfinServerUrl: d.jellyfinServerUrl.trim(),
  jellyfinAuth: d.jellyfinAuth,
  adminPassword: sent(s.adminPassword),
  emotePollMin: whole(d.emotePollMin),
  klipyKey: sent(s.klipyKey),
  turnKeyId: d.turnKeyId.trim(),
  turnKeyToken: sent(s.turnKeyToken),
  turnUrls: lines(d.turnUrls),
  turnSecret: sent(s.turnSecret),
  turnTtlS: whole(d.turnTtlS),
  turnForce: d.turnForce,
  ntfyUrl: d.ntfyUrl.trim(),
  ntfyTopic: d.ntfyTopic.trim(),
  ntfyToken: sent(s.ntfyToken),
  clientIpHeader: d.clientIpHeader.trim()
});
export type Payload = ReturnType<typeof payload>;
type Key = keyof Payload;

/** Each setting: the page it is on, the field an error about it goes under, and what the error calls it. */
const FIELDS: Readonly<Record<Key, { page: Page; el: FieldId; label: string }>> = {
  instanceName: { page: 'general', el: 'instanceName', label: 'Server name' },
  reactionSet: { page: 'chat', el: 'reactionSet', label: 'Reactions' },
  sevenTv: { page: 'chat', el: 'sevenSetIds', label: 'Emote sets' },
  historySize: { page: 'chat', el: 'historySize', label: 'Messages kept per room' },
  callStun: { page: 'calls', el: 'callStun', label: 'STUN servers' },
  relayProbe: { page: 'calls', el: 'relayProbe', label: 'The relay probe' },
  partyCopies: { page: 'rooms', el: 'partyCopies', label: 'Party copies' },
  roomGraceMin: { page: 'rooms', el: 'roomGraceMin', label: 'Keep an empty room for' },
  copyCacheGb: { page: 'rooms', el: 'copyCacheGb', label: 'Copy cache' },
  copyCacheDays: { page: 'rooms', el: 'copyCacheDays', label: 'Delete a cached copy unread for' },
  jellyfinPublicUrl: { page: 'jellyfin', el: 'jellyfinPublicUrl', label: 'Jellyfin address' },
  jellyfinServerUrl: { page: 'jellyfin', el: 'jellyfinServerUrl', label: 'Address this server uses' },
  jellyfinAuth: { page: 'jellyfin', el: 'jellyfinAuth', label: 'Sign in with Jellyfin' },
  adminPassword: { page: 'jellyfin', el: 'adminPassword', label: 'Admin password' },
  emotePollMin: { page: 'chat', el: 'emotePollMin', label: 'Check 7TV every' },
  klipyKey: { page: 'chat', el: 'klipyKey', label: 'KLIPY app key' },
  turnKeyId: { page: 'calls', el: 'turnKeyId', label: 'Cloudflare TURN key ID' },
  turnKeyToken: { page: 'calls', el: 'turnKeyToken', label: 'Cloudflare TURN API token' },
  turnUrls: { page: 'calls', el: 'turnUrls', label: 'Your own TURN server' },
  turnSecret: { page: 'calls', el: 'turnSecret', label: 'Its shared secret' },
  turnTtlS: { page: 'calls', el: 'turnTtlS', label: 'A credential lasts' },
  turnForce: { page: 'calls', el: 'turnForce', label: 'Always use the relay' },
  ntfyUrl: { page: 'notify', el: 'ntfyUrl', label: 'ntfy server' },
  ntfyTopic: { page: 'notify', el: 'ntfyTopic', label: 'Topic' },
  ntfyToken: { page: 'notify', el: 'ntfyToken', label: 'Access token' },
  clientIpHeader: { page: 'advanced', el: 'clientIpHeader', label: 'Viewer address header' }
};
const isKey = (x: string): x is Key => Object.hasOwn(FIELDS, x);

/** The pages with something on them that isn't saved. */
export function changedPages(now: Payload, saved: Payload): ReadonlySet<Page> {
  const differs = (k: Key) => JSON.stringify(now[k]) !== JSON.stringify(saved[k]);
  return new Set(
    Object.keys(FIELDS)
      .filter(isKey)
      .filter(differs)
      .map(k => FIELDS[k].page)
  );
}

/**
 * What the server refused. It names the setting first ("historySize must be ..."): said under that field, in its own
 * words. null: it is about none of them.
 */
export function refusal(said: string): { page: Page; el: FieldId; text: string } | null {
  const key = said.split(/[ .]/)[0] ?? '';
  if (!isKey(key)) return null;
  const { page, el, label } = FIELDS[key];
  return { page, el, text: label + said.replace(/^\S+/, '') };
}
