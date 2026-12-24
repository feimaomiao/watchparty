import type { CopyRecord } from './index-file.ts';
import { partName } from './record.ts';

// bytes per committed part: a stopped or cut-off download keeps every committed part and resumes
// after the last, so this is what a stop can cost (256 MiB until 2026-10-28: most of an episode)
export const PART = 32 * 1024 * 1024;
const FLUSH = 4 * 1024 * 1024; // write to disk in chunks of this size

type Chunk = Uint8Array<ArrayBuffer>;

// Writes a byte stream into committed parts: each full part is closed (committed) and recorded
// in rec.parts / rec.bytes before onCommit runs. dir is a FileSystemDirectoryHandle (or a fake).
export class PartSink {
  private readonly dir: Pick<FileSystemDirectoryHandle, 'getFileHandle'>;
  private readonly rec: Pick<CopyRecord, 'parts' | 'bytes'>;
  private readonly onCommit: () => unknown;
  private readonly part: number;
  private buf: Chunk[] = [];
  private bufLen = 0;
  private partLen = 0;
  private w: FileSystemWritableFileStream | null = null;

  constructor(dir: PartSink['dir'], rec: PartSink['rec'], onCommit: () => unknown, partSize?: number) {
    this.dir = dir;
    this.rec = rec;
    this.onCommit = onCommit;
    this.part = partSize || PART;
  }

  bytes(): number {
    return this.rec.bytes + this.partLen + this.bufLen;
  }

  private writer(): Promise<FileSystemWritableFileStream> {
    if (this.w) return Promise.resolve(this.w);
    return this.dir
      .getFileHandle(partName(this.rec.parts.length), { create: true })
      .then(h => h.createWritable())
      .then(w => (this.w = w));
  }

  flush(): Promise<void> {
    if (!this.bufLen) return Promise.resolve();
    const blob = new Blob(this.buf),
      n = this.bufLen;
    this.buf = [];
    this.bufLen = 0;
    return this.writer()
      .then(w => w.write(blob))
      .then(() => {
        this.partLen += n;
      });
  }

  commit(): Promise<unknown> {
    return this.flush().then(() => {
      if (!this.w) return null;
      return this.w.close().then(() => {
        this.rec.parts.push(this.partLen);
        this.rec.bytes += this.partLen;
        this.w = null;
        this.partLen = 0;
        return this.onCommit();
      });
    });
  }

  push(chunk: Chunk): Promise<unknown> {
    const room = this.part - this.partLen - this.bufLen;
    if (chunk.length < room) {
      this.buf.push(chunk);
      this.bufLen += chunk.length;
      return this.bufLen >= FLUSH ? this.flush() : Promise.resolve();
    }
    this.buf.push(chunk.subarray(0, room));
    this.bufLen += room;
    return this.commit().then(() => (chunk.length > room ? this.push(chunk.subarray(room)) : null));
  }

  end(): Promise<unknown> {
    return this.partLen || this.bufLen ? this.commit() : Promise.resolve();
  }

  // a cut-off download that can resume: what came down is kept as a (short) last part, so the resume
  // starts after it instead of losing up to a whole part (2026-11-09: ~a minute of a 4 Mbps link)
  keep(): Promise<unknown> {
    return (this.partLen || this.bufLen ? this.commit() : Promise.resolve()).then(null, () => this.abort());
  }

  abort(): Promise<void> {
    const w = this.w;
    this.w = null;
    this.buf = [];
    this.bufLen = 0;
    this.partLen = 0;
    return w ? w.abort().catch(() => {}) : Promise.resolve();
  }
}
