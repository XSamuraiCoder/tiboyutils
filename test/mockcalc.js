// Mock calculator speaking the DUSB protocol (calculator side). Test-only; written from libticalcs' framing, not from real hardware traces.
const assert = require('assert');
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function mockCalc(vars, opt) {
  opt = opt || {};
  const inbox = [], waiters = []; let buf = new Uint8Array(0), vp = null; const log = [];
  const push = b => { inbox.push(b); if (waiters.length) waiters.shift()(); };
  const rawOut = (type, data) => { const o = Uint8Array.from([...u32(data.length), type, ...data]); for (let i = 0; i < o.length; i += 64) push(o.slice(i, i + 64)); };   // the CE sends no zero-length packet after a packet that ends on a 64-byte boundary (libticalcs workaround_recv does nothing for CE models)
  let max = 1018, pend = [];
  async function vOut(type, data) { // calc -> host virtual packet with raw chunking; then wait for host acks (host sends them as raw ACKs; we ignore them)
    const full = Uint8Array.from([...u32(data.length), type >> 8, type & 255, ...data]); let o = 0;
    while (full.length - o > max) { rawOut(3, full.subarray(o, o + max)); o += max; } rawOut(4, full.subarray(o)); }
  async function onV(type, d) {
    log.push(type.toString(16));
    if (type === 1) return vOut(0x12, [0, 3, 0, 1, 0, 0, 0, 0, 7, 0xD0]);
    if (type === 9) { for (const v of vars) { const nm = [...new TextEncoder().encode(v.name)]; vOut(0x0A, [0, nm.length, ...nm, 0, 0, 3, 0, 1, 0, 0, 4, ...u32(v.data.length + 2), 0, 2, 0, 0, 4, 0xF0, 0x0F, 0, 0x15, 0, 3, 0, 0, 1, v.archived ? 1 : 0]); } return vOut(0xDD00, []); }
    if (type === 0x0C) { let j = 1; const nl = d[j++]; const name = new TextDecoder().decode(d.slice(j, j + nl)), v = vars.find(x => x.name === name);
      if (!v) return vOut(0xEE00, [0, 0x22]); const nm = [...new TextEncoder().encode(name)];
      vOut(0x0A, [0, nm.length, ...nm, 0, 0, 3, 0, 3, 0, 0, 1, v.archived ? 1 : 0, 0, 8, 0, 0, 4, 0, 0, 0, 0, 0, 1, 0, 0, 4, ...u32(v.data.length + 2)]); return vOut(0x0D, Uint8Array.from([v.data.length & 255, v.data.length >> 8, ...v.data])); }
    if (type === 0x0B) { let j = 1; const nl = d[j++]; const name = new TextDecoder().decode(d.slice(j, j + nl)); j += nl + 1; const size = d.slice(j, j + 4).reduce((a, b) => a * 256 + b, 0); j += 4; assert.strictEqual(d[j++], 1);
      const nattr = (d[j] << 8) | d[j + 1]; j += 2; assert.strictEqual(nattr, 3); const at = {};
      for (let i = 0; i < nattr; i++) { const id = (d[j] << 8) | d[j + 1], sz = (d[j + 2] << 8) | d[j + 3]; at[id] = d.slice(j + 4, j + 4 + sz); j += 4 + sz; }
      assert.deepStrictEqual([...at[2]], [0xF0, 0x0F, 0, 0x15]); assert.strictEqual(j, d.length); pend = { name, size, archived: at[3][0] }; if (opt.delayUs) await vOut(0xBB00, u32(opt.delayUs)); return vOut(0xAA00, [0xE0, 0]); }
    if (type === 0x0D) { assert.strictEqual(d.length, pend.size); assert.strictEqual(d[0] | (d[1] << 8), d.length - 2, 'the length prefix must be little-endian'); vars.push({ name: pend.name, data: Uint8Array.from(d.slice(2)), archived: !!pend.archived }); return vOut(0xAA00, [0xE0, 0]); }
    if (type === 0xDD00) return;
    if (type === 0x10) { let j = 1; const nl = d[j++]; const name = new TextDecoder().decode(d.slice(j, j + nl)); const i = vars.findIndex(x => x.name === name); if (i < 0) return vOut(0xEE00, [0, 0x22]); vars.splice(i, 1); return vOut(0xAA00, [0xE0, 0]); }
    throw new Error('mock: unhandled vpkt 0x' + type.toString(16));
  }
  let rx = new Uint8Array(0), vbuf = [], vtype = 0, vsize = 0, first = true;
  const io = {
    async send(b) {
      if (!b.length) return; rx = Uint8Array.from([...rx, ...b]);
      while (rx.length >= 5) { const sz = rx[0] * 16777216 + (rx[1] << 16) + (rx[2] << 8) + rx[3]; if (rx.length < 5 + sz) break; const type = rx[4], data = rx.slice(5, 5 + sz); rx = rx.slice(5 + sz);
        if (type === 1) { rawOut(2, u32(1024)); continue; } if (type === 5 || type === 2) continue;
        let d = data; if (first) { vsize = d[0] * 16777216 + (d[1] << 16) + (d[2] << 8) + d[3]; vtype = (d[4] << 8) | d[5]; d = d.slice(6); first = false; vbuf = []; } vbuf.push(...d);
        rawOut(5, [0xE0, 0]); if (type === 4) { first = true; assert.strictEqual(vbuf.length, vsize); await onV(vtype, Uint8Array.from(vbuf)); } } },
    async recv() { while (!inbox.length) await new Promise(r => waiters.push(r)); return inbox.shift(); }
  };
  return { io, vars, log };
}
module.exports = mockCalc;
