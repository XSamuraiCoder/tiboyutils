'use strict';
const assert = require('assert'), ST = require('../src/tbstate.js');
for (const gbc of [false, true]) {
  const st = new Uint8Array(gbc ? ST.SIZE_GBC : ST.SIZE_GB); let x = 7; for (let i = 0; i < st.length; i++) { x = (x * 1103515245 + 12345) >>> 0; st[i] = x >>> 16; }
  st.fill(0, 0xA0, 0x100);
  const regs = { 0xA0: gbc ? 1 : 0, 0xA1: 1, 0xA2: 0xB0, 0xA3: 0x11, 0xA4: 0x13, 0xA6: 0xD8, 0xA8: 0x4D, 0xAA: 0xFE, 0xAB: 0xFF, 0xAC: 0x50, 0xAD: 0x01, 0xAE: 0x34, 0xAF: 0x12, 0xB2: 0x21, 0xB3: 0x03, 0xB4: 5, 0xB5: 2, 0xB6: 1, 0xB7: 0 };
  for (const [k, v] of Object.entries(regs)) st[+k] = v;
  const io = a => 0x100 + (a & 0xFF); st[io(0xFF4D)] = 0; st[io(0xFF07)] = 5; st[io(0xFF0F)] = 0xE1; st[io(0xFF41)] = 0x80 | 0x08 | 2; st[io(0xFF45)] = 200; st[io(0xFF44)] = Math.floor(0x1234 / 114); st[io(0xFF04)] = (0x0321 * 4) >> 8;
  const tmpl = { wasmboyMemory: { gameBoyMemory: new Uint8Array(0x10000), wasmBoyInternalState: new Uint8Array(0x400), wasmBoyPaletteMemory: new Uint8Array(0x80), cartridgeRam: new Uint8Array(0x8000) } };
  const back = ST.fromWasmboy(ST.toWasmboy(st, new Uint8Array(0x8000), tmpl));
  const diff = []; for (let i = 0; i < st.length; i++) if (back[i] !== st[i]) diff.push('0x' + i.toString(16) + ':' + st[i] + '>' + back[i]);
  assert.deepStrictEqual(diff, [], 'round trip changed bytes (gbc=' + gbc + ')');
}
const ram = Uint8Array.of(0, 1, 2, 3); assert.strictEqual(ST.ramChecksum(ram), 10);
assert.strictEqual(ST.storedChecksum(ST.withChecksum(new Uint8Array(ST.SIZE_GB), ram)), 10);
assert.strictEqual(ST.slotName('PKMC', 'A'), 'PKMCStA'); assert.strictEqual(ST.ramName('PKMC', 'A'), 'PKMCSAV'); assert.strictEqual(ST.ramName('PKMC', 3), 'PKMCSv3');
console.log('ok state: TIBoyCE -> WasmBoy -> TIBoyCE round trip (GB and GBC), checksum, names');
