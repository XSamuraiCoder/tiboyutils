// TIBoyCE save state <-> WasmBoy 0.7.1 save state.
// TIBoyCE (tiboyce.asm / setup.asm): OAM at 0, CPU/MBC registers at 0xA0, FF00-FFFF at 0x100, VRAM at 0x200, then WRAM
// (and on GBC the palettes). <P>St<slot> goes with the cartridge RAM in <P>SAV (auto, slot A) or <P>Sv<slot>, tied by a checksum.
// WasmBoy (core/*.ts saveState): 50-byte slots of internal state, plus its memory: VRAM 0x0000, WRAM 0x4000, E000-FFFF at 0xC000.
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.TiboyState = factory(); }(this, function () {
  'use strict';
  const SIZE_GB = 0x4200, SIZE_GBC = 0xC280, IO = 0xDF00, OAM = 0xDE00, WRAM = 0x4000, CYCLES_LINE = 114, LINES = 154;
  const R = { SYSTEM: 0xA0, INT: 0xA1, AF: 0xA2, BC: 0xA4, DE: 0xA6, HL: 0xA8, SP: 0xAA, PC: 0xAC, FRAME: 0xAE, SERIAL: 0xB0, DIV: 0xB2, ROMBANK: 0xB4, RAMBANK: 0xB5, MBC: 0xB6, CPU: 0xB7 };
  const CHECKSUM_AT = 0xFD;

  const slotName = (prefix, slot) => prefix.slice(0, 5) + 'St' + slot;
  const ramName = (prefix, slot) => prefix.slice(0, 5) + (slot === 'A' ? 'SAV' : 'Sv' + slot);
  // Sum of the RAM AppVar's size word and contents, 24 bits.
  function ramChecksum(content) { let s = (content.length & 255) + (content.length >> 8); for (const b of content) s += b; return s & 0xFFFFFF; }
  const storedChecksum = st => st[CHECKSUM_AT] | (st[CHECKSUM_AT + 1] << 8) | (st[CHECKSUM_AT + 2] << 16);

  function copyState(w) { return { date: Date.now(), isAuto: false, wasmboyMemory: Object.fromEntries(Object.entries(w.wasmboyMemory).map(([k, v]) => [k, Uint8Array.from(v)])) }; }

  /** template: a WasmBoy save state of the same ROM (fields TIBoyCE has no equivalent for are kept from it). */
  function toWasmboy(st, ram, template) {
    if (st.length !== SIZE_GB && st.length !== SIZE_GBC) throw new Error('Not a TIBoyCE save state (' + st.length + ' B)');
    const gbc = st[R.SYSTEM] !== 0;
    if (gbc !== (st.length === SIZE_GBC)) throw new Error('Save state size does not match its system type');
    const out = copyState(template), m = out.wasmboyMemory, mem = m.gameBoyMemory, s = m.wasmBoyInternalState;
    const u16 = o => st[o] | (st[o + 1] << 8);
    const w8 = (slot, off, v) => { s[50 * slot + off] = v; }, wb = (slot, off, v) => w8(slot, off, v ? 1 : 0);
    const w16 = (slot, off, v) => { w8(slot, off, v & 255); w8(slot, off + 1, (v >> 8) & 255); };
    const w32 = (slot, off, v) => { w16(slot, off, v & 0xFFFF); w16(slot, off + 2, (v >>> 16) & 0xFFFF); };
    mem.fill(0, 0, 0xC000);
    mem.set(st.subarray(0x200, 0x200 + (gbc ? 0x4000 : 0x2000)), 0);
    const wramAt = gbc ? 0x4200 : 0x2200;
    mem.set(st.subarray(wramAt, wramAt + (gbc ? 0x8000 : 0x2000)), WRAM);
    mem.set(st.subarray(0, 0xA0), OAM);
    mem.set(st.subarray(0x100, 0x200), IO);
    if (gbc) m.wasmBoyPaletteMemory.set(st.subarray(0xC200, 0xC280));
    if (ram) { m.cartridgeRam.fill(0); m.cartridgeRam.set(ram.subarray(0, m.cartridgeRam.length)); }
    const io = a => st[0x100 + (a & 0xFF)];

    // CPU (slot 0): A B C D E H L F, SP, PC
    [st[R.AF + 1], st[R.BC + 1], st[R.BC], st[R.DE + 1], st[R.DE], st[R.HL + 1], st[R.HL], st[R.AF]].forEach((v, i) => w8(0, i, v));
    w16(0, 8, u16(R.SP)); w16(0, 10, u16(R.PC));
    const ime = !!(st[R.INT] & 1), halted = st[R.CPU] !== 0, dbl = gbc && !!(io(0xFF4D) & 0x80);
    wb(0, 0x11, halted && ime); wb(0, 0x12, halted && !ime); wb(0, 0x13, false); wb(0, 0x14, false); wb(0, 0x15, false); wb(0, 0x16, gbc); wb(0, 0x17, dbl);
    // PPU (slot 1)
    const frame = u16(R.FRAME) % (CYCLES_LINE * LINES * (dbl ? 2 : 1)), perLine = CYCLES_LINE * (dbl ? 2 : 1), ly = Math.floor(frame / perLine), lcdc = io(0xFF40);
    w32(1, 0, (frame % perLine) * 4); w8(1, 4, ly);
    w8(1, 5, io(0xFF43)); w8(1, 6, io(0xFF42)); w8(1, 7, io(0xFF4B)); w8(1, 8, io(0xFF4A)); w8(1, 9, io(0xFF41) & 3); w8(1, 10, io(0xFF45));
    [7, 6, 5, 4, 3, 2, 1, 0].forEach((bit, i) => wb(1, 0x0B + i, (lcdc >> bit) & 1));
    mem[IO + 0x44] = ly;
    // Interrupts (slot 2)
    const ie = io(0xFFFF), iff = io(0xFF0F) & 0x1F;
    wb(2, 0, ime); wb(2, 1, !!(st[R.INT] & 2)); w8(2, 0x10, ie); w8(2, 0x20, iff);
    for (let i = 0; i < 5; i++) { wb(2, 0x11 + i, (ie >> i) & 1); wb(2, 0x21 + i, (iff >> i) & 1); }
    // Memory bank controller (slot 4)
    w16(4, 0, st[R.ROMBANK]); w16(4, 2, st[R.RAMBANK] & 0x0F);
    wb(4, 4, !(st[R.MBC] & 2)); wb(4, 5, !(st[R.MBC] & 1));
    // Timers (slot 5): DIV is kept in machine cycles by TIBoyCE, in clock cycles by WasmBoy
    const tac = io(0xFF07);
    w32(5, 4, (u16(R.DIV) * 4) & 0xFFFF); w32(5, 8, io(0xFF05)); wb(5, 0x0C, false); wb(5, 0x0D, false); w32(5, 0x0E, [9, 3, 5, 7][tac & 3]);
    w32(5, 0x12, io(0xFF06)); wb(5, 0x16, tac & 4); w32(5, 0x17, tac & 3);
    mem[IO + 0x04] = ((u16(R.DIV) * 4) >> 8) & 255;
    // Sound mixer (slot 6); the channels restart when the game next triggers them
    const nr50 = io(0xFF24), nr51 = io(0xFF25);
    w32(6, 0, (nr50 >> 4) & 7); w32(6, 4, nr50 & 7);
    for (let i = 0; i < 4; i++) { wb(6, 8 + i, (nr51 >> (4 + i)) & 1); wb(6, 12 + i, (nr51 >> i) & 1); }
    wb(6, 0x10, io(0xFF26) & 0x80);
    return out;
  }

  /** WasmBoy save state -> TIBoyCE state bytes (the checksum is filled in by withChecksum). */
  function fromWasmboy(w) {
    const m = w.wasmboyMemory, mem = m.gameBoyMemory, s = m.wasmBoyInternalState;
    const r8 = (slot, off) => s[50 * slot + off], r16 = (slot, off) => r8(slot, off) | (r8(slot, off + 1) << 8), r32 = (slot, off) => r16(slot, off) + r16(slot, off + 2) * 65536;
    const gbc = !!r8(0, 0x16), st = new Uint8Array(gbc ? SIZE_GBC : SIZE_GB);
    const p16 = (o, v) => { st[o] = v & 255; st[o + 1] = (v >> 8) & 255; };
    st.set(mem.subarray(OAM, OAM + 0xA0), 0);
    st.set(mem.subarray(IO, IO + 0x100), 0x100);
    st.set(mem.subarray(0, gbc ? 0x4000 : 0x2000), 0x200);
    st.set(mem.subarray(WRAM, WRAM + (gbc ? 0x8000 : 0x2000)), gbc ? 0x4200 : 0x2200);
    if (gbc) st.set(m.wasmBoyPaletteMemory.subarray(0, 0x80), 0xC200);
    const [a, b, c, d, e, h, l, f] = [0, 1, 2, 3, 4, 5, 6, 7].map(i => r8(0, i));
    st[R.SYSTEM] = gbc ? 1 : 0;
    st[R.INT] = (r8(2, 0) ? 1 : 0) | (r8(2, 1) && !r8(2, 0) ? 2 : 0);
    p16(R.AF, (a << 8) | (f & 0xF0)); p16(R.BC, (b << 8) | c); p16(R.DE, (d << 8) | e); p16(R.HL, (h << 8) | l);
    p16(R.SP, r16(0, 8)); p16(R.PC, r16(0, 10));
    const dbl = !!r8(0, 0x17), perLine = CYCLES_LINE * (dbl ? 2 : 1), ly = r8(1, 4);
    p16(R.FRAME, (ly % LINES) * perLine + Math.min(perLine - 1, r32(1, 0) >> 2));
    p16(R.DIV, (r32(5, 4) >> 2) & 0x3FFF);
    st[R.ROMBANK] = r16(4, 0) & 255; st[R.RAMBANK] = r16(4, 2) & 0x0F;
    st[R.MBC] = (r8(4, 5) ? 0 : 1) | (r8(4, 4) ? 0 : 2);
    st[R.CPU] = r8(0, 0x11) || r8(0, 0x12) ? 1 : 0;
    // registers the emulator tracks internally
    const io = x => 0x100 + (x & 0xFF);
    st[io(0xFF04)] = (r32(5, 4) >> 8) & 255; st[io(0xFF05)] = r32(5, 8) & 255; st[io(0xFF06)] = r32(5, 0x12) & 255;
    st[io(0xFF0F)] = 0xE0 | (r8(2, 0x20) & 0x1F); st[io(0xFFFF)] = r8(2, 0x10);
    st[io(0xFF44)] = ly; st[io(0xFF41)] = 0x80 | (st[io(0xFF41)] & 0x78) | (ly === r8(1, 10) ? 4 : 0) | (r8(1, 9) & 3);
    return st;
  }
  function withChecksum(st, ramContent) { const n = ramContent ? ramChecksum(ramContent) : 0, out = Uint8Array.from(st); out[CHECKSUM_AT] = n & 255; out[CHECKSUM_AT + 1] = (n >> 8) & 255; out[CHECKSUM_AT + 2] = (n >> 16) & 255; return out; }
  return { SIZE_GB, SIZE_GBC, slotName, ramName, ramChecksum, storedChecksum, toWasmboy, fromWasmboy, withChecksum };
}));
