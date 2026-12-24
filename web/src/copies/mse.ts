// Jellyfin's fragments carry an absolute base-data-offset in each tfhd, which Chrome's MSE refuses
// ("TFHD base-data-offset not allowed by MSE"). Patched in place, the same length: the field goes,
// default-base-is-moof comes, an 8-byte free box after the tfhd keeps every size; each trun's data
// offset moves by (base - the moof's own file offset), 0 for Jellyfin's. buf: an ArrayBuffer whose
// byte 0 is at file offset off. -> trafs patched.
export function mseFix(buf: ArrayBuffer, off: number): number {
  const u = new Uint8Array(buf),
    dv = new DataView(buf);
  let n = 0;
  const typeAt = (s: number) => String.fromCharCode(...u.subarray(s + 4, s + 8));
  function each(s: number, e: number, fn: (type: string, at: number, size: number) => void) {
    while (s + 8 <= e) {
      const sz = dv.getUint32(s);
      if (sz < 8 || s + sz > e) return;
      fn(typeAt(s), s, sz);
      s += sz;
    }
  }
  each(0, u.length, function (t, ms, msz) {
    if (t !== 'moof') return;
    each(ms + 8, ms + msz, function (t2, ts, tsz) {
      if (t2 !== 'traf') return;
      let tf = -1;
      const runs: number[] = [];
      each(ts + 8, ts + tsz, function (t3, s3) {
        if (t3 === 'tfhd') tf = s3;
        else if (t3 === 'trun') runs.push(s3);
      });
      if (tf < 0) return;
      const vf = dv.getUint32(tf + 8),
        flags = vf & 0xffffff;
      if (!(flags & 1)) return;
      const sz = dv.getUint32(tf),
        base = dv.getUint32(tf + 16) * 4294967296 + dv.getUint32(tf + 20),
        delta = base - (off + ms);
      u.copyWithin(tf + 16, tf + 24, tf + sz);
      dv.setUint32(tf, sz - 8);
      dv.setUint32(tf + 8, (vf >>> 24) * 16777216 + ((flags & ~1) | 0x020000));
      dv.setUint32(tf + sz - 8, 8);
      u[tf + sz - 4] = 102;
      u[tf + sz - 3] = 114;
      u[tf + sz - 2] = 101;
      u[tf + sz - 1] = 101; // 'free'
      runs.forEach(function (p) {
        if (dv.getUint32(p + 8) & 1) dv.setInt32(p + 16, dv.getInt32(p + 16) + delta);
      });
      n++;
    });
  });
  return n;
}
