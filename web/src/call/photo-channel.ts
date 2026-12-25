// A photo on a pair's `photo` channel: {t:'photo', rid, w, h, size}, the JPEG in binary chunks, {t:'end', rid}.
import { parseJson } from '../shared/json.ts';
import { number, shape, text } from '../shared/shape.ts';
import type { Still } from './still.ts';

export type PhotoNote = { t: 'photo'; rid: string; w: number; h: number; size: number } | { t: 'end'; rid: string };

const readNote = shape({ rid: text }, { t: text, w: number, h: number, size: number });
/** The text among the bytes; null for what this page doesn't know. */
export function readPhotoNote(raw: string): PhotoNote | null {
  const m = readNote(parseJson(raw));
  if (m?.t === 'photo') return { t: 'photo', rid: m.rid, w: (m.w ?? 0) | 0, h: (m.h ?? 0) | 0, size: m.size ?? 0 };
  return m?.t === 'end' ? { t: 'end', rid: m.rid } : null;
}

export const P2P_MAX = 32 << 20;
const P2P_CHUNK = 64 * 1024,
  P2P_HIGH = 4 << 20,
  P2P_LOW = 1 << 20;
// Held back while the channel's buffer is full (one photo at a time: photoBusy), so a slow link never balloons the
// browser's send queue.
export function sendPhotoP2P(ch: RTCDataChannel, rid: string, shot: Still): Promise<void> {
  const note = (m: PhotoNote) => ch.send(JSON.stringify(m));
  return blobBytes(shot.blob).then(function (buf) {
    note({ t: 'photo', rid, w: shot.w, h: shot.h, size: buf.byteLength });
    let off = 0;
    return new Promise(function (resolve, reject) {
      function pump() {
        if (ch.readyState !== 'open') {
          ch.onbufferedamountlow = null;
          reject(new Error('photo channel closed'));
          return;
        }
        try {
          while (off < buf.byteLength && ch.bufferedAmount < P2P_HIGH) {
            ch.send(buf.slice(off, off + P2P_CHUNK));
            off += P2P_CHUNK;
          }
          if (off < buf.byteLength) {
            ch.bufferedAmountLowThreshold = P2P_LOW;
            ch.onbufferedamountlow = pump;
            return;
          }
          ch.onbufferedamountlow = null;
          note({ t: 'end', rid });
          resolve();
        } catch (e) {
          ch.onbufferedamountlow = null;
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      }
      pump();
    });
  });
}
function readBlob(read: (r: FileReader) => void): Promise<FileReader['result']> {
  return new Promise(function (resolve, reject) {
    const r = new FileReader();
    r.onload = function () {
      resolve(r.result);
    };
    r.onerror = function () {
      reject(r.error || new Error('read'));
    };
    read(r);
  });
}
function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer();
  return readBlob(r => r.readAsArrayBuffer(blob)).then(function (bytes) {
    if (bytes instanceof ArrayBuffer) return bytes;
    throw new Error('read');
  });
}
/** For the chat socket, when there is no channel. */
export function blobBase64(blob: Blob): Promise<string> {
  return readBlob(r => r.readAsDataURL(blob)).then(function (url) {
    return typeof url === 'string' ? url.slice(url.indexOf(',') + 1) : '';
  });
}
