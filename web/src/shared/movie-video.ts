/**
 * The movie's <video>: the first one that isn't ours. The chat panel carries its own videos (call self-view and tiles)
 * and is usually built before the player, so it comes first in the DOM; with floating video they sit in the floating
 * .wp-float instead.
 */
export function movieVideo(doc: Pick<Document, 'getElementsByTagName'> = document): HTMLVideoElement | null {
  for (const v of doc.getElementsByTagName('video')) if (!v.closest('.wp-panel, .wp-float')) return v;
  return null;
}
