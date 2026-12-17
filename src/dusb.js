/* TI DUSB link protocol (84 Plus CE / 83 Premium CE) over any byte transport, plus a WebUSB transport.
 * Ported from the framing in libticalcs (dusb_rpkt/dusb_vpkt/dusb_cmd). UMD: globalThis.TiboyDusb or module.exports. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.TiboyDusb = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const RAW = { BUF_REQ: 1, BUF_ALLOC: 2, DATA: 3, LAST: 4, ACK: 5 };
  const V = { PING: 0x0001, DIR_REQ: 0x0009, VAR_HDR: 0x000A, RTS: 0x000B, VAR_REQ: 0x000C, CNTS: 0x000D, MODIF: 0x0010, MODE_OK: 0x0012, ACK: 0xAA00, DELAY: 0xBB00, EOT: 0xDD00, ERR: 0xEE00 };
  const AID = { SIZE: 0x01, TYPE: 0x02, ARCHIVED: 0x03, VERSION: 0x08, DATATYPE: 0x11 };
  const APPVAR = 0x15, MAXLEN = 1018;
  const be32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], be16 = n => [(n >> 8) & 255, n & 255];
  const rd32 = (a, o) => ((a[o] * 16777216) + (a[o + 1] << 16) + (a[o + 2] << 8) + a[o + 3]);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const asciiBytes = s => Array.from(s, c => c.charCodeAt(0) & 255);
  function concat(parts) { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }

  // name field: empty -> single 0 byte; otherwise len, bytes, NUL
  const nameField = s => s ? [s.length, ...asciiBytes(s), 0] : [0];
  const attr = (id, bytes) => [...be16(id), ...be16(bytes.length), ...bytes];

  class Link {
    constructor(io, opt) { this.io = io; this.buf = new Uint8Array(0); this.max = MAXLEN; this.timeout = (opt && opt.timeout) || 20000; this.slowTimeout = (opt && opt.slowTimeout) || 600000; this.slowUntil = 0; this.log = (opt && opt.log) || (() => {}); this.onStatus = (opt && opt.onStatus) || (() => {}); }
    _read() {
      if (!this._p) this._p = this.io.recv().then(c => { this._p = null; if (c && c.length) this.buf = concat([this.buf, c]); }, e => { this._p = null; throw e; });   // data is buffered when the read finishes, even if nobody is waiting
      return this._p;
    }
    async _fill(n) {                                        // reports after 5 s of silence, so a long wait does not look like a hang
      if (this.buf.length >= n) return;
      const t0 = Date.now(), tick = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); if (s >= 5) this.onStatus('Waiting for the calculator… ' + s + ' s. It may be busy defragmenting its Archive; keep it connected.'); }, 1000);
      try { await this._fillInner(n); } finally { clearInterval(tick); }
    }
    async _fillInner(n) {
      while (this.buf.length < n) {
        const slow = Date.now() < this.slowUntil, lim = slow ? this.slowTimeout : this.timeout;
        let t; await Promise.race([this._read(), new Promise((_, rej) => { t = setTimeout(() => rej(new Error('The calculator did not answer (timeout after ' + Math.round(lim / 1000) + ' s). Check that it is on and on the home screen, not showing a menu or a prompt.')), lim); })]);
        clearTimeout(t);
      }
    }
    async sendRaw(type, data) {
      const out = concat([Uint8Array.from([...be32(data.length), type]), data]);
      await this.io.send(out);
      if (type === RAW.LAST && out.length % 64 === 0) await this.io.send(new Uint8Array(0));   // CE quirk: terminate the transfer with a zero-length packet
    }
    async recvRaw() {
      await this._fill(5); const size = rd32(this.buf, 0); await this._fill(5 + size);
      const r = { type: this.buf[4], data: this.buf.slice(5, 5 + size) }; this.buf = this.buf.slice(5 + size); return r;
    }
    async _ackRaw() {
      let r = await this.recvRaw();
      if (r.type === RAW.BUF_REQ) { await this.sendRaw(RAW.BUF_ALLOC, Uint8Array.from(be32(rd32(r.data, 0)))); r = await this.recvRaw(); }
      if (r.type !== RAW.ACK) throw new Error('Protocol error: expected a data acknowledgement, got raw type ' + r.type);
    }
    async sendV(type, data) {
      data = data instanceof Uint8Array ? data : Uint8Array.from(data);
      const full = concat([Uint8Array.from([...be32(data.length), ...be16(type)]), data]);
      let off = 0;
      while (full.length - off > this.max) { await this.sendRaw(RAW.DATA, full.subarray(off, off + this.max)); await this._ackRaw(); off += this.max; }
      await this.sendRaw(RAW.LAST, full.subarray(off)); await this._ackRaw();
    }
    async recvV() {
      let first = true, size = 0, type = 0; const parts = [];
      for (;;) {
        const r = await this.recvRaw();
        if (r.type !== RAW.DATA && r.type !== RAW.LAST) throw new Error('Protocol error: unexpected raw packet type ' + r.type);
        let d = r.data; if (first) { size = rd32(d, 0); type = (d[4] << 8) | d[5]; d = d.subarray(6); first = false; }
        parts.push(d); await this.sendRaw(RAW.ACK, Uint8Array.from([0xE0, 0x00]));
        if (r.type === RAW.LAST) break;
      }
      const data = concat(parts);
      if (type === V.DELAY) {                                    // flow control: the calculator asks us to wait (usually a few ms; longer while it is busy, e.g. cleaning up the Archive)
        const ms = Math.min(rd32(data, 0) / 1000, 120000); if (ms >= 1500) this.onStatus('Waiting for the calculator (' + Math.round(ms / 1000) + ' s)… keep it connected.');
        await sleep(ms); this.slowUntil = Date.now() + this.slowTimeout; return this.recvV();
      }
      if (type === V.ERR) { const code = data.length >= 2 ? (data[0] << 8) | data[1] : 0; throw Object.assign(new Error('The calculator reported an error (code 0x' + code.toString(16) + '). ' + ({ 0x0C: 'It is out of memory: free space (remove other games or AppVars, or reset the Archive) and try again.', 0x22: 'The variable was not found.' }[code] || 'If the variable already exists, delete it first.')), { code }); }
      return { type, size, data };
    }
    async expectAck() { const r = await this.recvV(); if (r.type !== V.ACK) throw new Error('Protocol error: expected an acknowledgement, got 0x' + r.type.toString(16)); }

    async connect(attempts) {
      let r = null, last = null; const keep = this.timeout; this.timeout = 4000;
      try {
        for (let i = 0; i < (attempts || 3) && !r; i++) {
          try { await this.sendRaw(RAW.BUF_REQ, Uint8Array.from(be32(1024))); r = await this.recvRaw(); } catch (e) { last = e; this.buf = new Uint8Array(0); this.onStatus('No answer yet, retrying (' + (i + 1) + ')…'); if (/USB|transfer|disconnect|NetworkError|lost/i.test(String(e && e.message))) throw e; }
        }
      } finally { this.timeout = keep; }
      if (!r) throw new Error('The calculator did not answer the handshake. Make sure it is on and on the home screen, then unplug and replug the cable.' + (last ? ' (' + last.message + ')' : ''));
      if (r.type !== RAW.BUF_ALLOC) throw new Error('Handshake failed: unexpected reply (is this a TI-84 Plus CE / TI-83 Premium CE?)');
      this.max = Math.min(rd32(r.data, 0), MAXLEN);
      await this.sendV(V.PING, [...be16(3), ...be16(1), ...be16(0), ...be16(0), ...be16(0x07D0)]);
      const m = await this.recvV(); if (m.type !== V.MODE_OK) throw new Error('Handshake failed: unexpected reply 0x' + m.type.toString(16));
      return this;
    }
    _parseHeader(d) {
      let j = 0; const fl = d[j++]; if (fl) j += fl + 1;
      const nl = d[j++]; let name = ''; for (let i = 0; i < nl; i++) name += String.fromCharCode(d[j + i]); if (nl) j += nl + 1;
      const n = (d[j] << 8) | d[j + 1]; j += 2; const attrs = {};
      for (let i = 0; i < n; i++) { const id = (d[j] << 8) | d[j + 1], ok = !d[j + 2]; j += 3; if (ok) { const sz = (d[j] << 8) | d[j + 1]; attrs[id] = d.slice(j + 2, j + 2 + sz); j += 2 + sz; } }
      return { name, attrs };
    }
    /** Lists the variables on the calculator: [{name, type, size, archived}] */
    _resync() { this.buf = new Uint8Array(0); }                                    // stale buffered bytes between commands are dropped
    async list() { this.slowUntil = Date.now() + this.slowTimeout; try { return await this._list(); } finally { this.slowUntil = 0; } }
    async get(name) { this.slowUntil = Date.now() + this.slowTimeout; try { return await this._get(name); } finally { this.slowUntil = 0; } }
    async _list() {
      this._resync();
      await this.sendV(V.DIR_REQ, [...be32(3), ...be16(AID.SIZE), ...be16(AID.TYPE), ...be16(AID.ARCHIVED), 0, 1, 0, 1, 0, 1, 1]);
      const out = [];
      for (;;) {
        const r = await this.recvV(); if (r.type === V.EOT) break;
        if (r.type !== V.VAR_HDR) throw new Error('Protocol error: unexpected packet 0x' + r.type.toString(16) + ' in directory listing');
        const h = this._parseHeader(r.data), a = h.attrs;
        out.push({ name: h.name, size: a[AID.SIZE] ? rd32(a[AID.SIZE], 0) : 0, type: a[AID.TYPE] ? a[AID.TYPE][3] : 0, archived: !!(a[AID.ARCHIVED] && a[AID.ARCHIVED][0]) });
      }
      return out;
    }
    /** Downloads an AppVar's contents: {data, archived, version} */
    async _get(name) {
      this._resync();
      await this.sendV(V.VAR_REQ, [...nameField(''), ...nameField(name), 1, 255, 255, 255, 255, ...be16(3), ...be16(AID.ARCHIVED), ...be16(AID.VERSION), ...be16(AID.SIZE), ...be16(1), ...attr(AID.DATATYPE, [0xF0, 0x07, 0x00, APPVAR]), 0, 0]);
      const h = await this.recvV(); if (h.type !== V.VAR_HDR) throw new Error('Protocol error: unexpected packet 0x' + h.type.toString(16));
      const a = this._parseHeader(h.data).attrs, c = await this.recvV();
      if (c.type !== V.CNTS) throw new Error('Protocol error: expected variable contents, got 0x' + c.type.toString(16));
      return { data: c.data.slice(2), raw: c.data, archived: !!(a[AID.ARCHIVED] && a[AID.ARCHIVED][0]), version: a[AID.VERSION] ? a[AID.VERSION][3] : 0 };
    }
    /** Uploads an AppVar (contents only, not a .8xv file). */
    async put(name, data, archived) {
      this._resync();
      if (!/^[A-Za-z0-9]{1,8}$/.test(name)) throw new Error('Invalid variable name: ' + name);
      const body = new Uint8Array(data.length + 2); body[0] = data.length & 255; body[1] = data.length >> 8; body.set(data, 2);   // the calculator stores AppVar data as a 2-byte length plus the contents (libtifiles sends the .8xv from offset 72)
      await this.sendV(V.RTS, [...nameField(''), ...nameField(name), ...be32(body.length), 1, ...be16(3),
        ...attr(AID.TYPE, [0xF0, 0x0F, 0x00, APPVAR]), ...attr(AID.ARCHIVED, [archived ? 1 : 0]), ...attr(AID.VERSION, [0, 0, 0, 0])]);
      this.slowUntil = Date.now() + this.slowTimeout;           // writing to a fragmented Archive can trigger a long garbage collection
      this.onStatus('Transferring ' + name + ' (' + data.length.toLocaleString() + ' bytes)… keep the calculator connected.');
      await this.expectAck(); await this.sendV(V.CNTS, body); await this.expectAck(); await this.sendV(V.EOT, []); this.slowUntil = 0; await sleep(50);
    }
    /** Deletes an AppVar (protection ignored). */
    async del(name) {
      this._resync();
      this.slowUntil = Date.now() + this.slowTimeout;           // deleting from the Archive can also trigger a garbage collection
      await this.sendV(V.MODIF, [...nameField(''), ...nameField(name), ...be16(1), ...attr(AID.DATATYPE, [0xF0, 0x0B, 0x00, APPVAR]), 1, 0, 0, ...be16(0)]);
      await this.expectAck(); this.slowUntil = 0;
    }
  }

  // WebUSB transport: claims the first interface with a bulk IN and bulk OUT endpoint.
  async function openWebUsb(device, opt) {
    await device.open();
    try { await device.selectConfiguration(1); } catch (e) { if (device.configuration === null) throw e; }   // libticables always selects configuration 1, then claims interface 0
    let found = null;
    for (const i of device.configuration.interfaces) for (const al of i.alternates) {
      const inn = al.endpoints.find(e => e.direction === 'in' && e.type === 'bulk'), out = al.endpoints.find(e => e.direction === 'out' && e.type === 'bulk');
      if (inn && out && !found) found = { num: i.interfaceNumber, alt: al.alternateSetting, inn, out };
    }
    if (!found) throw new Error('No bulk endpoints found on this USB device.');
    await device.claimInterface(found.num); if (found.alt) await device.selectAlternateInterface(found.num, found.alt);
    const tr = (opt && opt.trace) || null, hex = u => Array.from(u.subarray(0, 24), b => b.toString(16).padStart(2, '0')).join('') + (u.length > 24 ? '…(' + u.length + ')' : '');
    const io = {
      async send(b) {
        if (tr) tr('>> ' + hex(b));
        for (let attempt = 0; ; attempt++) {                                       // one retry after a transfer error or stall, clearing the endpoint first
          try { const r = await device.transferOut(found.out.endpointNumber, b); if (r.status === 'ok') return; if (r.status === 'stall' && !attempt) { await device.clearHalt('out', found.out.endpointNumber); continue; } throw new Error('USB write failed: ' + r.status); }
          catch (e) { if (attempt || !e || e.name !== 'NetworkError') throw e; try { await device.clearHalt('out', found.out.endpointNumber); } catch (x) { /* ignore */ } }
        }
      },
      async recv() { const r = await device.transferIn(found.inn.endpointNumber, found.inn.packetSize || 64); if (r.status === 'stall') { await device.clearHalt('in', found.inn.endpointNumber); return new Uint8Array(0); } const u = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength); if (tr && u.length) tr('<< ' + hex(u)); return u; },
      async close() { try { await device.releaseInterface(found.num); } catch (e) { /* ignore */ } try { await device.close(); } catch (e) { /* ignore */ } }
    };
    const link = new Link(io, opt); link.io = io; return link;
  }
  // Reuses an already-authorised calculator without a prompt; otherwise asks the user to pick one.
  async function requestDevice() {
    const known = (await navigator.usb.getDevices()).filter(d => d.vendorId === 0x0451);
    return known.length === 1 ? known[0] : navigator.usb.requestDevice({ filters: [{ vendorId: 0x0451 }] });
  }
  // Turns low-level USB errors into advice a person can act on.
  function friendlyError(e) {
    const m = String((e && e.message) || e), n = e && e.name;
    if (n === 'NotFoundError' || /No device selected/i.test(m)) return 'No calculator was selected.';
    if (n === 'SecurityError' || /access denied|permission/i.test(m)) return 'The browser was not allowed to open the calculator. Close TI Connect CE and any other tab using it. On Linux the USB device also needs a udev rule that gives your user access.';
    if (/claimInterface|busy|in use|Unable to claim/i.test(m)) return 'Another program is using the calculator (TI Connect CE, another tab, or a leftover session). Close it, then unplug and replug the cable.';
    if (n === 'NetworkError' || /transfer|disconnected|device has been lost|stall/i.test(m)) return 'The USB connection was interrupted. Unplug and replug the cable, then connect again.';
    return m;
  }
  return { Link, openWebUsb, requestDevice, friendlyError, V, RAW, MAXLEN };
});
