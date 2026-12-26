const KB = 1024,
  MB = KB * 1024;
export const GB = MB * 1024;

export function sizeText(bytes: number | null | undefined): string {
  if (bytes == null || isNaN(bytes)) return '?';
  if (bytes >= 1023.5 * MB) return (bytes / GB).toFixed(bytes >= 99.95 * GB ? 0 : 1) + ' GB';
  if (bytes >= MB || bytes <= 0) return Math.round(Math.max(0, bytes) / MB) + ' MB';
  return Math.round(bytes / KB) + ' KB';
}
