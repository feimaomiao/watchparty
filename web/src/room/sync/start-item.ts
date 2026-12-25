// Something put on for the room.
import { CodedError } from '../../shared/errors.ts';
import { readItems } from '../../shared/jellyfin.ts';
import type { Item } from '../../shared/jellyfin.ts';
import { R } from '../page/core.ts';
import { jf } from '../page/jellyfin.ts';
import { msg, playerBack } from '../page/stage.ts';
import { send } from '../page/wire.ts';

const QUEUE_MAX = 30;

const list = async (path: string): Promise<Item[]> => readItems(await jf(path))?.Items ?? [];

// A series stands for an episode: its Next Up (else its first episode).
async function playable(it: Item): Promise<Item> {
  if (it.Type === 'Series') {
    const mine = '?userId=' + R.A?.user,
      [next] = await list('/Shows/NextUp' + mine + '&seriesId=' + it.Id + '&limit=1'),
      ep = next ?? (await list('/Shows/' + it.Id + '/Episodes' + mine + '&limit=1'))[0];
    if (!ep) throw new CodedError('empty', 'this series has no episodes');
    return R.item(ep.Id);
  }
  // any other folder (a season, a collection: an old Watch together link) is nothing the room can load
  if (it.IsFolder) throw new CodedError('folder', 'pick an episode or a movie');
  return it;
}
/** The rest of the season, after this episode. */
async function queueAfter(it: Item): Promise<string[]> {
  if (it.Type !== 'Episode' || !it.SeriesId) return [];
  try {
    const eps = await list(
      '/Shows/' +
        it.SeriesId +
        '/Episodes?userId=' +
        R.A?.user +
        '&startItemId=' +
        it.Id +
        '&limit=' +
        QUEUE_MAX +
        '&fields='
    );
    return eps.map(e => e.Id).filter(id => id !== it.Id);
  } catch {
    return [];
  }
}
// Start an item for the room: paused at Jellyfin's resume position the first time (a room link
// with ?item=), from the start when picked from the search; episodes queue the rest of the season.
async function start(id: string, resume: boolean): Promise<void> {
  const it = await playable(await R.item(id)),
    pos = resume ? (it.UserData?.PlaybackPositionTicks ?? 0) / 1e7 : 0,
    queue = await queueAfter(it);
  // a failed player picking something is its Retry: it steers again, and what it picked loads
  if (R.failed) {
    playerBack();
    R.stopItem();
  }
  send({ type: 'tl-load', item: it.Id, pos: Math.round(pos * 1000) / 1000, queue, play: false });
}
export function startItem(id: string, resume = false): void {
  start(id, resume).catch((e: unknown) => {
    msg("Couldn't open that item (" + ((e instanceof Error && e.message) || String(e)) + ').');
  });
}
