// Protocol self-test against a mock calculator that implements the calculator side of the framing (independently of Link's helpers).
const assert = require('assert'), D = require('../src/dusb.js'), T = require('../src/core.js');
const mockCalc = require('./mockcalc.js');
(async () => {
  const vars = [{ name: 'MYGAMSAV', data: Uint8Array.from([0, 1, 2, 3]), archived: true }], m = mockCalc(vars);
  const link = await new D.Link(m.io, { timeout: 2000 }).connect(); assert.strictEqual(link.max, 1018);
  let l = await link.list(); assert.deepStrictEqual(l, [{ name: 'MYGAMSAV', size: 6, type: 0x15, archived: true }]);
  const g = await link.get('MYGAMSAV'); assert.deepStrictEqual([...g.data], [0, 1, 2, 3]); assert(g.archived);
  await assert.rejects(link.get('NOPE'), /error \(code 0x22\)/);
  // multi-packet uploads, sizes that straddle the 1018-byte raw limit and the 64-byte USB packet boundary
  for (const [k, n] of [1, 1012, 1013, 1018, 2500, 65000].entries()) {
    const data = new Uint8Array(n).map((_, i) => (i * 7 + n) & 255); await link.put('BIG' + k, data, true);
    const back = await link.get('BIG' + k); assert(Buffer.from(back.data).equals(Buffer.from(data)), 'roundtrip ' + n); assert(back.archived);
  }
  await link.del('BIG1'); assert(!(await link.list()).some(v => v.name === 'BIG1'));
  // real payload: a TIBoyCE save AppVar survives the round trip through the link
  const sav = new Uint8Array(32768).map((_, i) => (i * 31) & 255), app = T.savToAppvar(sav, 'MYGAMSAV', true), parsed = T.parseAppvar(app);
  await link.put('SAVEX', parsed.data, true); const r = await link.get('SAVEX'); const back = T.appvarToSav(T.buildAppvar('MYGAMSAV', r.data, true));
  assert(Buffer.from(back.sav).equals(Buffer.from(sav)), 'save roundtrip');
  // long delay packet: the link waits it out (no timeout), reports a neutral wait message and a transfer message
  { const dv = [], m2 = mockCalc([], { delayUs: 2000000 }), st = []; const l2 = await new D.Link(m2.io, { timeout: 150, onStatus: x => st.push(x) }).connect();
    const t0 = Date.now(); await l2.put('DEFRAG', Uint8Array.of(1, 2, 3), true); const dt = Date.now() - t0;
    assert(dt >= 1900 && dt < 9000, 'waited for the delay, took ' + dt); assert(st.some(x => /Waiting for the calculator/.test(x)) && st.some(x => /Transferring DEFRAG/.test(x)) && !st.some(x => /defragment/i.test(x)), 'status: ' + st.join('|'));
    assert.deepStrictEqual([...(await l2.get('DEFRAG')).data], [1, 2, 3]); }
  // a silent calculator still times out in normal mode
  { const m3 = mockCalc([]); const l3 = await new D.Link(m3.io, { timeout: 150, slowTimeout: 150 }).connect(); m3.io.send = async () => {}; await assert.rejects(l3.list(), /did not answer/); }
  // a read that timed out is not lost: the next read picks up the same transfer
  { const be = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; let reads = 0;
    const io = { async send() {}, recv() { reads++; return new Promise(r => setTimeout(() => r(Uint8Array.from([...be(4), 2, 0, 0, 3, 255])), 300)); } };
    const l = new D.Link(io, { timeout: 100 }); await assert.rejects(l.recvRaw(), /did not answer/); l.timeout = 2000; const r = await l.recvRaw();
    assert.strictEqual(r.type, 2); assert.strictEqual(reads, 1, 'no second concurrent read was started'); }
  // handshake retries when the first request is ignored
  { const m4 = mockCalc([]); let dropped = 0; const send = m4.io.send; m4.io.send = async b => { if (!dropped++) return; return send(b); };
    const st = []; const l4 = await new D.Link(m4.io, { onStatus: x => st.push(x) }).connect(); assert.strictEqual(l4.max, 1018); assert(st.some(x => /retrying/.test(x))); }
  // The calculator can go quiet for a long time mid-listing (Archive defragmentation): the link must wait, not give up, and say so.
  { const m6 = mockCalc([{ name: 'A', data: new Uint8Array(3) }, { name: 'B', data: new Uint8Array(3) }, { name: 'C', data: new Uint8Array(3) }]), st = [];
    const l6 = await new D.Link(m6.io, { timeout: 100, slowTimeout: 9000, onStatus: x => st.push(x) }).connect(); const rv = m6.io.recv; let n = 0;
    m6.io.recv = async () => { if (++n === 3) await new Promise(r => setTimeout(r, 6200)); return rv(); };
    const got6 = await l6.list(); assert.strictEqual(got6.length, 3); assert(st.some(x => /defragmenting/.test(x)), 'no wait message'); }
  // Browser read semantics: a bulk-IN transfer of N bytes completes only when N bytes arrived or a SHORT packet ended it.
  // The CE sends no zero-length packet after a packet that ends on a 64-byte boundary, so asking for more than one packet hangs.
  { const data53 = Uint8Array.from({ length: 53 }, (_, i) => i);                   // 5 (raw hdr) + 6 (virtual hdr) + 53 = 64 bytes: ends exactly on a packet boundary
    const m5 = mockCalc([{ name: 'EDGE', data: data53, archived: false }]); 
    const ep = [{ direction: 'in', type: 'bulk', endpointNumber: 1, packetSize: 64 }, { direction: 'out', type: 'bulk', endpointNumber: 2, packetSize: 64 }];
    const dev = { configuration: null, async open() {}, async close() {}, async selectConfiguration() { this.configuration = { interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, endpoints: ep }] }] }; }, async claimInterface() {}, async releaseInterface() {}, async clearHalt() {},
      async transferOut(e, d) { await m5.io.send(new Uint8Array(d)); return { status: 'ok' }; },
      async transferIn(e, len) { const out = []; for (;;) { const p = await m5.io.recv(); out.push(...p); if (p.length < 64 || out.length >= len) break; }   // blocks while more could still arrive
        const u = Uint8Array.from(out); return { status: 'ok', data: new DataView(u.buffer) }; } };
    const l5 = await D.openWebUsb(dev, { timeout: 3000 }); await l5.connect();
    const got = await Promise.race([l5.get('EDGE'), new Promise((_, rej) => setTimeout(() => rej(new Error('hung on a packet that ends on a 64-byte boundary')), 4000))]);
    assert.deepStrictEqual([...got.data], [...data53]); }
  // a transfer error on a write is retried once; stale bytes between commands are dropped
  { const m7 = mockCalc([{ name: 'RT', data: new Uint8Array(5) }]); let failed = 0;
    const ep = [{ direction: 'in', type: 'bulk', endpointNumber: 1, packetSize: 64 }, { direction: 'out', type: 'bulk', endpointNumber: 2, packetSize: 64 }];
    const dev = { configuration: null, async open() {}, async close() {}, async selectConfiguration() { this.configuration = { interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, endpoints: ep }] }] }; }, async claimInterface() {}, async releaseInterface() {}, async clearHalt() {},
      async transferOut(e, d) { if (!failed++) throw Object.assign(new Error('A transfer error has occurred.'), { name: 'NetworkError' }); await m7.io.send(new Uint8Array(d)); return { status: 'ok' }; },
      async transferIn(e, len) { const p = await m7.io.recv(); return { status: 'ok', data: new DataView(p.buffer, p.byteOffset, p.byteLength) }; } };
    const l7 = await D.openWebUsb(dev, { timeout: 3000 }); await l7.connect(); assert(failed >= 2, 'the failed write was not retried');
    l7.buf = Uint8Array.from([1, 2, 3]); const ls7 = await l7.list(); assert.strictEqual(ls7.length, 1); }
  // friendly error messages
  assert(/not allowed/.test(D.friendlyError(Object.assign(new Error('x'), { name: 'SecurityError' })))); assert(/interrupted/.test(D.friendlyError(Object.assign(new Error('x'), { name: 'NetworkError' }))));
  console.log('ok dusb: handshake, list, get, put (1..65000 B), delete, save roundtrip'); 
})().catch(e => { console.error(e); process.exit(1); });
