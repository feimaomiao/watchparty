export const NOT_THE_MOVIE = 'wp-float';
export const mayBeMovie = (v: Element): boolean => !v.closest(`.wp-panel, .${NOT_THE_MOVIE}`);
export function movieVideo(doc: Pick<Document, 'getElementsByTagName'> = document): HTMLVideoElement | null {
  for (const v of doc.getElementsByTagName('video')) if (mayBeMovie(v)) return v;
  return null;
}
