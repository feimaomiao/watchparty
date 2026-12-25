// KLIPY's search: what is asked, and what is made of an answer.
import type { KlipyAttached } from '../shared/protocol.gen.ts';
import { flag, listOf, shape, text, type Reader } from '../shared/shape.ts';
import { klipyUrl } from '../overlay/gifs.ts';

const PER_PAGE = 24,
  SIDE_MAX = 2048; // watchparty/chat/gifs.py GIF_SIDE_MAX

export function searchUrl(key: string, q: string, page: number, filter: string): string {
  return (
    `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/search?q=${encodeURIComponent(q)}&page=${page}` +
    `&per_page=${PER_PAGE}&content_filter=${encodeURIComponent(filter)}&format_filter=webp,gif`
  );
}

/** A GIF it found. gif: as a message carries it; small: the picture to pick it by. */
export interface Found {
  gif: KlipyAttached;
  small: { url: string };
}
export interface Answer {
  items: readonly Found[];
  more: boolean; // there is another page
}
/** Why there is no answer: too many searches, a key it doesn't know, or out of reach. */
export type Refusal = 'many' | 'refused' | 'away';

const side: Reader<number> = x =>
  typeof x === 'number' && Number.isInteger(x) && x > 0 && x <= SIDE_MAX ? x : undefined;
const readPicture = shape({ url: x => klipyUrl(x) || undefined, width: side, height: side }, {}),
  readKinds = shape({}, { webp: readPicture, gif: readPicture }),
  readSizes = shape({}, { hd: readKinds, md: readKinds, sm: readKinds, xs: readKinds });
const readId: Reader<string> = x =>
  (typeof x === 'string' || typeof x === 'number') && /^[A-Za-z0-9_-]{1,200}$/.test(String(x)) ? String(x) : undefined;
const whatever: Reader<unknown> = x => x;
const readItem = shape({ file: readSizes }, { type: whatever, slug: readId, id: readId, title: text });

type Sizes = NonNullable<ReturnType<typeof readSizes>>;
/** The picture in the first of `sizes` that the server would take: a WebP, else a GIF. */
function pictureOf(file: Sizes, sizes: readonly (keyof Sizes)[]) {
  return (
    sizes.map(size => file[size]?.webp).find(p => p !== undefined) ??
    sizes.map(size => file[size]?.gif).find(p => p !== undefined)
  );
}
/** An item of its answer; null for what can't be sent (an ad, a GIF with no size that fits). */
export function gifOf(x: unknown): Found | null {
  const item = readItem(x),
    id = item?.slug ?? item?.id;
  if (!item || id === undefined || (item.type && item.type !== 'gif')) return null;
  const sent = pictureOf(item.file, ['md', 'sm', 'hd', 'xs']),
    small = pictureOf(item.file, ['sm', 'xs', 'md', 'hd']);
  if (!sent || !small) return null;
  const name = (item.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'GIF';
  return { gif: { kind: 'klipy', id, url: sent.url, w: sent.width, h: sent.height, name }, small };
}

const readAnswer = shape({}, { result: flag, data: shape({}, { data: listOf(whatever), has_next: flag }) });
/** What it said: a status, and its JSON or null. Its docs don't say what a refusal looks like, so the status decides
 * (a key it doesn't know is a 404). */
export function answerOf(status: number, json: unknown): Answer | { say: Refusal } {
  const answer = status >= 200 && status < 300 ? readAnswer(json) : undefined;
  if (status === 429) return { say: 'many' };
  if ([401, 403, 404].includes(status) || answer?.result === false) return { say: 'refused' };
  if (!answer?.data?.data) return { say: 'away' };
  return { items: answer.data.data.map(gifOf).filter(f => f !== null), more: answer.data.has_next === true };
}
