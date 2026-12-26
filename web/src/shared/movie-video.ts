export function movieVideo(doc: Pick<Document, 'getElementsByTagName'> = document): HTMLVideoElement | null {
  for (const v of doc.getElementsByTagName('video')) if (!v.closest('.wp-panel, .wp-float')) return v;
  return null;
}
