/* tiboyutils core: pure JS, no DOM. Works in browsers (file://) and Node.
 * Ports the formats used by TIBoyCE's tiboyce-romgen and tiboyce-convertsav
 * (https://github.com/calc84maniac/tiboyce). */
(function (root) {
  'use strict';

  const MAX_VAR_SIZE = 65512;
  const MAX_APPVAR_DATA = 0xFFFC - 19; // C: file_length (19 + data) <= 0xFFFC

  // ---------------------------------------------------------------- LZF ----
  function lzfDecompress(src, start, end, outLen) {
    const out = new Uint8Array(outLen);
    let ip = start, op = 0;
    while (ip < end) {
      let ctrl = src[ip++];
      if (ctrl < 32) {
        ctrl++;
        if (op + ctrl > outLen || ip + ctrl > end) throw new Error('LZF: corrupt literal run');
        while (ctrl--) out[op++] = src[ip++];
      } else {
        let len = ctrl >> 5;
        if (len === 7) len += src[ip++];
        const ref = op - ((ctrl & 0x1f) << 8) - 1 - src[ip++];
        len += 2;
        if (ref < 0 || op + len > outLen) throw new Error('LZF: corrupt back-reference');
        for (let i = 0; i < len; i++) out[op++] = out[ref + i];
      }
    }
    if (op !== outLen) throw new Error('LZF: size mismatch');
    return out;
  }

  // Returns compressed bytes, or null if the result would exceed maxOut.
  function lzfCompress(data, maxOut) {
    const n = data.length;
    if (maxOut <= 0) return null;
    const out = new Uint8Array(maxOut);
    const table = new Int32Array(1 << 16).fill(-1);
    let ip = 0, op = 0, litStart = 0;
    const hash = i => ((data[i] << 8 | data[i + 1]) ^ (data[i + 1] << 8 | data[i + 2]) ^ (data[i] << 4)) * 2654435761 >>> 16 & 0xFFFF;
    function flushLiterals(upto) {
      while (litStart < upto) {
        const run = Math.min(32, upto - litStart);
        if (op + run + 1 > maxOut) return false;
        out[op++] = run - 1;
        for (let i = 0; i < run; i++) out[op++] = data[litStart++];
      }
      return true;
    }
    while (ip + 2 < n) {
      const h = hash(ip);
      const ref = table[h];
      table[h] = ip;
      if (ref >= 0 && ip - ref - 1 < 8192 &&
          data[ref] === data[ip] && data[ref + 1] === data[ip + 1] && data[ref + 2] === data[ip + 2]) {
        let len = 3;
        const maxLen = Math.min(264, n - ip);
        while (len < maxLen && data[ref + len] === data[ip + len]) len++;
        if (!flushLiterals(ip)) return null;
        const off = ip - ref - 1, l = len - 2;
        if (l < 7) {
          if (op + 2 > maxOut) return null;
          out[op++] = (off >> 8) | (l << 5);
        } else {
          if (op + 3 > maxOut) return null;
          out[op++] = (off >> 8) | (7 << 5);
          out[op++] = l - 7;
        }
        out[op++] = off & 0xFF;
        ip += len;
        litStart = ip;
      } else {
        ip++;
      }
    }
    if (!flushLiterals(n)) return null;
    return out.subarray(0, op);
  }

  // ------------------------------------------------------------- AppVar ----
  function concat(parts) {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  function u16(n) { return Uint8Array.of(n & 0xFF, (n >> 8) & 0xFF); }

  // Builds a complete .8xv file for an AppVar (type 0x15).
  function buildAppvar(name, data, archived) {
    if (name.length > 8) throw new Error('AppVar name too long: ' + name);
    if (data.length > MAX_APPVAR_DATA) throw new Error('AppVar data too large');
    const head = new Uint8Array(11 + 42 + 2 + 19);
    const enc = new TextEncoder();
    head.set(enc.encode('**TI83F*'), 0);
    head[8] = 0x1A; head[9] = 0x0A; // [10] and the 42-byte comment stay zero
    const v = 53 + 2; // start of the "var" section (after file_length)
    const fileLength = 19 + data.length;
    head.set(u16(fileLength), 53);
    head.set(u16(13), v);                    // header_length
    head.set(u16(data.length + 2), v + 2);   // data_length
    head[v + 4] = 0x15;                      // type: AppVar
    head.set(enc.encode(name), v + 5);       // name, NUL padded to 8
    head[v + 13] = 0;                        // version
    head[v + 14] = archived ? 0x80 : 0x00;   // flag
    head.set(u16(data.length + 2), v + 15);  // data_length (inner)
    head.set(u16(data.length), v + 17);      // var_length
    const body = concat([head, data]);
    let sum = 0;
    for (let i = v; i < body.length; i++) sum = (sum + body[i]) & 0xFFFF;
    return concat([body, u16(sum)]);
  }

  // Parses and validates a .8xv AppVar; returns {name, archived, data}.
  function parseAppvar(b) {
    if (b.length < 74) throw new Error('Header is missing from AppVar');
    if (String.fromCharCode(...b.subarray(0, 8)) !== '**TI83F*') throw new Error('File signature invalid');
    const rd = o => b[o] | (b[o + 1] << 8);
    const fileLength = rd(53);
    if (b.length !== 55 + fileLength + 2) throw new Error('File length invalid');
    let sum = 0;
    for (let i = 55; i < b.length - 2; i++) sum = (sum + b[i]) & 0xFFFF;
    if (sum !== rd(b.length - 2)) throw new Error('File checksum invalid');
    const headerLength = rd(55), dataLength = rd(57);
    if (fileLength !== headerLength + dataLength + 4) throw new Error('Variable length invalid');
    const d = 57 + headerLength;
    const innerData = rd(d), varLength = rd(d + 2);
    if (varLength !== innerData - 2 || varLength !== dataLength - 2) throw new Error('Variable length invalid');
    let name = '';
    for (let i = 0; i < 8 && b[60 + i]; i++) name += String.fromCharCode(b[60 + i]);
    return { name, type: b[59], archived: (b[69] & 0x80) !== 0, data: b.subarray(d + 4, d + 4 + varLength) };
  }

  // -------------------------------------------------------------- ROM ------
  const MBC_NAMES = {
    0x00: 'ROM only', 0x01: 'MBC1', 0x02: 'MBC1+RAM', 0x03: 'MBC1+RAM+BATTERY', 0x05: 'MBC2', 0x06: 'MBC2+BATTERY',
    0x08: 'ROM+RAM', 0x09: 'ROM+RAM+BATTERY', 0x0B: 'MMM01', 0x0C: 'MMM01+RAM', 0x0D: 'MMM01+RAM+BATTERY',
    0x0F: 'MBC3+TIMER+BATTERY', 0x10: 'MBC3+TIMER+RAM+BATTERY', 0x11: 'MBC3', 0x12: 'MBC3+RAM', 0x13: 'MBC3+RAM+BATTERY',
    0x19: 'MBC5', 0x1A: 'MBC5+RAM', 0x1B: 'MBC5+RAM+BATTERY', 0x1C: 'MBC5+RUMBLE', 0x1D: 'MBC5+RUMBLE+RAM',
    0x1E: 'MBC5+RUMBLE+RAM+BATTERY', 0x20: 'MBC6', 0x22: 'MBC7+SENSOR+RUMBLE+RAM+BATTERY',
    0xFC: 'POCKET CAMERA', 0xFD: 'BANDAI TAMA5', 0xFE: 'HuC3', 0xFF: 'HuC1+RAM+BATTERY'
  };
  const RAM_SIZES = { 0: 0, 1: 2048, 2: 8192, 3: 32768, 4: 131072, 5: 65536 };

  function asciiZ(b, start, len) {
    let s = '';
    for (let i = start; i < start + len && b[i]; i++) s += String.fromCharCode(b[i]);
    return s;
  }

  function inspectRom(rom) {
    if (rom.length < 0x150) throw new Error('Not a valid GB ROM (shorter than the 0x150-byte header)');
    let hc = 0;
    for (let i = 0x134; i <= 0x14C; i++) hc = (hc - rom[i] - 1) & 0xFF;
    let gsum = 0;
    for (let i = 0; i < rom.length; i++) if (i !== 0x14E && i !== 0x14F) gsum = (gsum + rom[i]) & 0xFFFF;
    const type = rom[0x147];
    const pages = Math.ceil(rom.length / 0x4000);
    const pageLens = [];
    for (let p = 0; p < pages; p++) pageLens.push(pageLength(rom, p * 0x4000, rom.length - p * 0x4000));
    const stored = pageLens.reduce((a, l) => a + l, 0);
    return {
      title: asciiZ(rom, 0x134, 15),
      cgb: rom[0x143] === 0x80 ? 'GB+GBC' : rom[0x143] === 0xC0 ? 'GBC only' : 'GB',
      sgb: rom[0x146] === 3,
      cartType: type,
      mbc: MBC_NAMES[type] || ('Unknown (0x' + type.toString(16) + ')'),
      romSizeCode: rom[0x148],
      ramSizeCode: rom[0x149],
      ramBytes: RAM_SIZES[rom[0x149]] || 0,
      hasBattery: /BATTERY/.test(MBC_NAMES[type] || ''),
      headerChecksumOk: hc === rom[0x14D],
      globalChecksumOk: gsum === ((rom[0x14E] << 8) | rom[0x14F]),
      bytes: rom.length,
      sizeOk: rom.length === (0x8000 << rom[0x148]) ,
      pages, tooLarge: pages > 256,
      storedBytes: stored,
      pageLens
    };
  }

  // Trailing-byte trimming exactly as tiboyce-romgen's get_page_length.
  function pageLength(rom, off, remaining) {
    const full = Math.min(remaining, 0x4000);
    let len = full;
    const trim = rom[off + len - 1];
    do { len--; } while (len > 0 && rom[off + len - 1] === trim);
    if (len === 0 && trim === 0) return 0;
    return ((len & 0xFF) ? (len | 0xFF) : len) + 1;
  }

  // Port of best_fit(): mutates `pages` ([{length, index}], length includes +3)
  // so the chosen subset occupies the tail; returns the chosen count.
  function bestFit(pages, n) {
    const part = pages.slice(0, n).sort((a, b) => (a.length - b.length) || (a.index - b.index));
    for (let i = 0; i < n; i++) pages[i] = part[i];
    const W = MAX_VAR_SIZE + 1;
    const ss = new Uint8Array((n + 1) * W);
    ss[0] = 1;
    for (let p = 0; p < n; p++) {
      const len = pages[p].length, cur = (p + 1) * W, prev = p * W;
      ss.copyWithin(cur, prev, prev + W);
      for (let s = len; s <= MAX_VAR_SIZE; s++) ss[cur + s] |= ss[prev + s - len];
    }
    let size = MAX_VAR_SIZE;
    while (!ss[n * W + size]) size--;
    let count = 0;
    for (let p = n - 1; p >= 0; p--) {
      const len = pages[p].length;
      if (size >= len && ss[p * W + size - len]) {
        count++;
        size -= len;
        const t = pages[n - count];
        pages[n - count] = pages[p];
        pages[p] = t;
      }
    }
    return count;
  }

  // Returns [[pageIndex, ...], ...] — page groups per ROM AppVar.
  function packPlan(pageLens) {
    const pages = pageLens.map((l, i) => ({ length: l + 3, index: i }));
    const groups = [];
    let remaining = pages.length;
    while (remaining > 0) {
      let use = bestFit(pages, remaining);
      if (use <= 0) throw new Error('Error choosing pages for AppVar');
      const g = [];
      while (use-- > 0) { remaining--; g.push(pages[remaining].index); }
      groups.push(g);
    }
    return groups;
  }

  function sanitizeTitle(t) {
    let s = '';
    for (const ch of t) { const c = ch.charCodeAt(0); s += (c < 0x20 || c > 0x7F) ? '?' : ch; }
    return s.slice(0, 255);
  }

  function validatePrefix(p) {
    if (p.length < 1 || p.length > 5) return 'Prefix must be 1-5 characters';
    if (!/^[A-Z][A-Za-z0-9]*$/.test(p)) return 'Prefix must begin with a capital letter and be alphanumeric';
    return null;
  }

  // Equivalent of tiboyce-romgen: returns [{name:'XXXXX.8xv'|..., bytes}] (metadata first).
  function packRom(rom, opts) {
    const prefix = opts.prefix, archived = opts.archived !== false;
    const err = validatePrefix(prefix);
    if (err) throw new Error(err);
    const info = inspectRom(rom);
    if (info.tooLarge) throw new Error('ROM is too large! (more than 256 pages / 4 MiB)');
    const title = sanitizeTitle(opts.title ? opts.title : info.title);
    const enc = new TextEncoder();
    const pageLens = info.pageLens;
    const files = [];
    const meta = concat([enc.encode('TIBOYCE\0'), Uint8Array.of(info.pages & 0xFF, title.length), enc.encode(title)]);
    files.push({ name: prefix + '.8xv', bytes: buildAppvar(prefix, meta, archived) });
    packPlan(pageLens).forEach((group, i) => {
      const parts = [];
      for (const idx of group) {
        parts.push(Uint8Array.of(idx), u16(pageLens[idx]), rom.subarray(idx * 0x4000, idx * 0x4000 + pageLens[idx]));
      }
      const name = prefix + 'R' + String(i).padStart(2, '0');
      files.push({ name: name + '.8xv', bytes: buildAppvar(name, concat(parts), archived) });
    });
    return files;
  }

  // ---------------------------------------------------------------- Saves --
  function validateSavName(n) {
    if (!/^[A-Z][A-Za-z0-9]*SAV$/.test(n) || n.length < 4 || n.length > 8)
      return 'Name must be 4-8 chars, start with a capital letter, be alphanumeric, and end with SAV';
    return null;
  }

  function savToAppvar(sav, name, archived) {
    const err = validateSavName(name);
    if (err) throw new Error(err);
    if (sav.length > 32768 + 48) throw new Error('Save files larger than 32KB are not supported');
    const comp = lzfCompress(sav, sav.length - 3);
    const data = comp
      ? concat([Uint8Array.of(1), u16(sav.length), comp])
      : concat([Uint8Array.of(0), sav]);
    return buildAppvar(name, data, archived !== false);
  }

  function appvarToSav(bytes) {
    const v = parseAppvar(bytes);
    const d = v.data;
    if (d[0] === 0) return { name: v.name, sav: d.slice(1) };
    if (d[0] === 1) return { name: v.name, sav: lzfDecompress(d, 3, d.length, d[1] | (d[2] << 8)) };
    throw new Error('Invalid compression type ' + d[0]);
  }

  // --------------------------------------------------------------- WasmBoy --
  // WasmBoy keys cartridge RAM in IndexedDB ("wasmboy"/"keyval") by ROM header
  // bytes 0x134..0x14E, and sizes it by cartridge type (see its ram.js).
  function wasmboyHeader(rom) { return rom.slice(0x134, 0x14F); }
  function wasmboyRamSize(rom) {
    const t = rom[0x147];
    if (t === 0) return 0;
    if (t >= 0x01 && t <= 0x03) return 0x8000;
    if (t >= 0x05 && t <= 0x06) return 0x800;
    if (t >= 0x0F && t <= 0x13) return 0x8000;
    if (t >= 0x19 && t <= 0x1E) return 0x20000;
    return 0;
  }
  function savForWasmboy(rom, sav) {
    const size = wasmboyRamSize(rom);
    if (!size) throw new Error('This cartridge type has no save RAM WasmBoy can use');
    const out = new Uint8Array(size);
    out.set(sav.subarray(0, size));
    return out;
  }
  // Trim WasmBoy's RAM to what the header declares (so the .sav is standard-sized).
  function savFromWasmboy(rom, ram) {
    const declared = rom[0x147] >= 5 && rom[0x147] <= 6 ? 512 : (RAM_SIZES[rom[0x149]] || ram.length);
    return ram.slice(0, Math.min(declared, ram.length));
  }

  // ------------------------------------------------------------------ ZIP --
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  function u32(n) { return Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255); }

  // Store-only zip writer.
  function buildZip(entries) {
    const enc = new TextEncoder(), locals = [], central = [];
    let offset = 0;
    for (const e of entries) {
      const nm = enc.encode(e.name), crc = crc32(e.bytes);
      const lh = concat([u32(0x04034B50), u16(20), u16(0), u16(0), u16(0), u16(0x21), u32(crc), u32(e.bytes.length), u32(e.bytes.length), u16(nm.length), u16(0), nm]);
      locals.push(lh, e.bytes);
      central.push(concat([u32(0x02014B50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0x21), u32(crc), u32(e.bytes.length), u32(e.bytes.length), u16(nm.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), nm]));
      offset += lh.length + e.bytes.length;
    }
    const cd = concat(central);
    return concat([...locals, cd, u32(0x06054B50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(cd.length), u32(offset), u16(0)]);
  }

  // kind: 'zip' | 'b83' | 'b84'  (mirrors romgen's bundle layout)
  function bundle(files, kind) {
    const entries = files.map(f => ({ name: f.name, bytes: f.bytes }));
    if (kind !== 'zip') {
      const enc = new TextEncoder();
      const dev = kind === 'b83' ? '83CE' : '84CE';
      const meta = enc.encode('bundle_identifier:TI Bundle\nbundle_format_version:1\nbundle_target_device:' + dev +
        '\nbundle_target_type:CUSTOM\nbundle_comments:Created by tiboyutils\n');
      entries.push({ name: 'METADATA', bytes: meta });
      let sum = 0;
      for (const e of entries) sum = (sum + crc32(e.bytes)) >>> 0;
      entries.push({ name: '_CHECKSUM', bytes: enc.encode(sum.toString(16) + '\r\n') });
    }
    return buildZip(entries);
  }

  // Lists every file in a zip (stored or deflate). Async: inflating uses DecompressionStream.
  async function unzip(z) {
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    let eocd = -1;
    for (let i = z.length - 22; i >= Math.max(0, z.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Not a zip file');
    const n = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const out = [];
    for (let i = 0; i < n; i++) {
      if (dv.getUint32(p, true) !== 0x02014B50) throw new Error('Bad zip directory');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(z.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + el + cl;
      if (name.endsWith('/')) continue;
      const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
      const raw = z.subarray(start, start + csize);
      let bytes;
      if (method === 0) bytes = raw.slice();
      else if (method === 8) {
        const ds = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        bytes = new Uint8Array(await new Response(ds).arrayBuffer());
        if (bytes.length !== usize) throw new Error('Zip entry size mismatch: ' + name);
      } else throw new Error('Unsupported zip compression method ' + method + ' for ' + name);
      out.push({ name, bytes });
    }
    return out;
  }

  // Reads the first .gb/.gbc inside a zip.
  async function romFromZip(z) {
    const e = (await unzip(z)).find(x => /\.(gb|gbc)$/i.test(x.name));
    if (!e) throw new Error('No .gb or .gbc file found in zip archive');
    return e;
  }

  // Per-file footprint of a pack: [{name, bytes, pages:[idx], kind}] + total. `groups` = packPlan(info.pageLens).
  function summarize(info, prefix, title, groups) {
    const t = sanitizeTitle(title || info.title);
    const files = [{ name: prefix, kind: 'meta', pages: [], bytes: 76 + 8 + 2 + t.length }];
    groups.forEach((g, i) => files.push({
      name: prefix + 'R' + String(i).padStart(2, '0'), kind: 'rom', pages: g.slice().sort((a, b) => a - b),
      bytes: 76 + g.reduce((a, idx) => a + 3 + info.pageLens[idx], 0)
    }));
    return { files, total: files.reduce((a, f) => a + f.bytes, 0) };
  }

  // Actionable findings about a ROM for TIBoyCE. level: 'ok' | 'info' | 'warn' | 'err'
  const TIBOY_MBCS = new Set([0x00, 0x01, 0x02, 0x03, 0x05, 0x06, 0x08, 0x09, 0x0F, 0x10, 0x11, 0x12, 0x13, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E]);
  function diagnose(info) {
    const out = [];
    const add = (level, text) => out.push({ level, text });
    if (info.tooLarge) add('err', 'ROM has ' + info.pages + ' pages; TIBoyCE supports at most 256 (4 MiB).');
    add(info.headerChecksumOk ? 'ok' : 'warn', info.headerChecksumOk ? 'Header checksum valid.' : 'Header checksum is wrong: likely a bad dump or a modified header.');
    if (!info.globalChecksumOk) add('info', 'Global checksum mismatch (ignored by most emulators and real hardware).');
    if (!info.sizeOk) add('warn', 'File size (' + info.bytes + ' B) does not match the size declared in the header (code 0x' + info.romSizeCode.toString(16) + '); the dump may be truncated or padded.');
    if (!TIBOY_MBCS.has(info.cartType)) add('warn', 'Cartridge type ' + info.mbc + ': TIBoyCE has handlers for MBC1/2/3/5 only (per its source), so this may not run.');
    else add('ok', 'Cartridge type ' + info.mbc + ' is handled by TIBoyCE.');
    if (info.ramBytes > 32768) add('err', 'Save RAM is ' + info.ramBytes / 1024 + ' KiB; the save converter rejects saves over 32 KiB.');
    if (info.cgb === 'GBC only') add('info', 'GBC-only game: TIBoyCE supports Game Boy Color.');
    if (info.sgb) add('info', 'Uses Super Game Boy features, which TIBoyCE does not support (the game still runs).');
    if (info.hasBattery && info.ramBytes === 0 && info.cartType !== 0x05 && info.cartType !== 0x06) add('info', 'Battery-backed cartridge with no RAM declared in the header.');
    if (info.cartType === 0x0F || info.cartType === 0x10) add('info', 'Has a real-time clock; the save file may carry extra RTC bytes.');
    return out;
  }

  // Decode one 8x8 2bpp tile at mem[off..off+16) into out[64] of 0..3.
  function decodeTile(mem, off, out) {
    for (let r = 0; r < 8; r++) {
      const lo = mem[off + r * 2], hi = mem[off + r * 2 + 1];
      for (let x = 0; x < 8; x++) out[r * 8 + x] = (((hi >> (7 - x)) & 1) << 1) | ((lo >> (7 - x)) & 1);
    }
    return out;
  }

  const api = {
    lzfCompress, lzfDecompress, buildAppvar, parseAppvar, inspectRom, packRom, packPlan, pageLength,
    validatePrefix, validateSavName, savToAppvar, appvarToSav,
    wasmboyHeader, wasmboyRamSize, savForWasmboy, savFromWasmboy,
    crc32, buildZip, bundle, unzip, romFromZip, sanitizeTitle, summarize, diagnose, decodeTile
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TiboyCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
