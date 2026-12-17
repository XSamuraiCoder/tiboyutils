// Verifies the JS core against the original C tools (set TIBOY_C_DIR to a dir holding built
// `romgen` and `convertsav` binaries). Without it, only self-consistency tests run.
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const T = require('../src/core.js');
const cdir = process.env.TIBOY_C_DIR;

function rng(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24; }
function makeRom(banks, seed, type = 0x03, ramCode = 3) {
  const r = rng(seed), rom = new Uint8Array(banks * 0x4000);
  for (let b = 0; b < banks; b++) {
    const used = b === 0 ? 0x4000 : Math.floor(r() / 256 * 0x4000) + (r() << 6) % 0x4000 >> 0;
    const lim = Math.min(0x4000, used);
    for (let i = 0; i < lim; i++) rom[b * 0x4000 + i] = (i % 7 === 0) ? r() : (b * 3 + (i >> 5)) & 0xFF; // compressible-ish
    if (b % 3 === 2) rom.fill(0xFF, b * 0x4000 + lim, (b + 1) * 0x4000);
  }
  rom.set(Buffer.from('TESTGAME\0'), 0x134); rom[0x147] = type; rom[0x148] = Math.log2(banks) - 1; rom[0x149] = ramCode;
  let hc = 0; for (let i = 0x134; i <= 0x14C; i++) hc = (hc - rom[i] - 1) & 0xFF; rom[0x14D] = hc;
  return rom;
}
let n = 0; const ok = m => console.log('ok', ++n, m);

// LZF round trips
for (const len of [1, 5, 100, 4096, 32768, 32816]) {
  const r = rng(len), d = new Uint8Array(len).map((_, i) => (i % 11 < 6 ? 0 : r()));
  const c = T.lzfCompress(d, d.length - 3);
  if (c) assert.deepStrictEqual(T.lzfDecompress(c, 0, c.length, d.length), d);
}
ok('lzf roundtrip');

// AppVar save roundtrip, including incompressible data
for (const [len, mode] of [[8192, 'zero'], [32768, 'rand'], [2048, 'text']]) {
  const r = rng(len), d = new Uint8Array(len).map((_, i) => mode === 'zero' ? 0 : mode === 'rand' ? r() : 65 + (i % 5));
  const av = T.savToAppvar(d, 'ZELDASAV', true);
  assert.deepStrictEqual(Buffer.from(T.appvarToSav(av).sav), Buffer.from(d));
}
ok('sav <-> appvar roundtrip');

assert.throws(() => T.savToAppvar(new Uint8Array(10), 'BADNAME'));
assert.throws(() => T.packRom(makeRom(2, 1), { prefix: 'bad' }));
ok('validation');

const info = T.inspectRom(makeRom(8, 3));
assert(info.headerChecksumOk && info.pages === 8);
ok('inspect');

// footprint sizes must equal the real packed file sizes
{
  const rom = makeRom(32, 9), info = T.inspectRom(rom), groups = T.packPlan(info.pageLens);
  const sum = T.summarize(info, 'GAME', 'My Game', groups), real = T.packRom(rom, { prefix: 'GAME', title: 'My Game' });
  assert.deepStrictEqual(sum.files.map(f => [f.name + '.8xv', f.bytes]), real.map(f => [f.name, f.bytes.length]));
  assert(T.diagnose(info).some(d => d.level === 'ok'));
  assert(T.diagnose(T.inspectRom(makeRom(2, 1, 0x22, 3))).some(d => d.level === 'warn' && /MBC/.test(d.text)));
  const px = T.decodeTile(Uint8Array.of(0xF0, 0, 0xF0, 0, 0xF0, 0, 0xF0, 0, 0xF0, 0, 0xF0, 0, 0xF0, 0, 0xFF, 0xFF), 0, new Uint8Array(64));
  assert.strictEqual(px[0], 1); assert.strictEqual(px[4], 0); assert.strictEqual(px[63], 3);
  ok('footprint == packed sizes, diagnose, tile decode');
}

// parseAppvar reports the real name and archive flag
(() => { for (const [n, a] of [['CALC', true], ['MYGAMSAV', false], ['A', true]]) { const x = T.parseAppvar(T.buildAppvar(n, Uint8Array.of(1, 2, 3), a)); assert.strictEqual(x.name, n); assert.strictEqual(x.archived, a); assert.deepStrictEqual([...x.data], [1, 2, 3]); } ok('parseAppvar name + archive flag'); })();

// zip: store + deflate entries, folders, bundle layout
(async () => {
  const zlib = require('zlib'), files = [{ name: 'a/one.bin', bytes: Uint8Array.of(1, 2, 3) }, { name: 'two.txt', bytes: Buffer.from('hello hello hello hello') }];
  const back = await T.unzip(T.buildZip(files));
  assert.deepStrictEqual(back.map(f => [f.name, Buffer.from(f.bytes).toString('hex')]), files.map(f => [f.name, Buffer.from(f.bytes).toString('hex')]));
  // hand-built deflate entry
  const raw = Buffer.from('deflate me deflate me deflate me'), def = zlib.deflateRawSync(raw), nm = Buffer.from('d.txt');
  const u16 = n => Buffer.from([n & 255, n >> 8]), u32 = n => Buffer.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]), crc = T.crc32(raw);
  const lh = Buffer.concat([u32(0x04034B50), u16(20), u16(0), u16(8), u16(0), u16(0x21), u32(crc), u32(def.length), u32(raw.length), u16(nm.length), u16(0), nm, def]);
  const cd = Buffer.concat([u32(0x02014B50), u16(20), u16(20), u16(0), u16(8), u16(0), u16(0x21), u32(crc), u32(def.length), u32(raw.length), u16(nm.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), nm]);
  const z = Buffer.concat([lh, cd, u32(0x06054B50), u16(0), u16(0), u16(1), u16(1), u32(cd.length), u32(lh.length), u16(0)]);
  assert.strictEqual(Buffer.from((await T.unzip(new Uint8Array(z)))[0].bytes).toString(), raw.toString());
  ok('unzip: stored + deflate entries');
})().catch(e => { console.error(e); process.exit(1); });

if (cdir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiboytest-'));
  for (const [banks, seed] of [[2, 1], [8, 2], [32, 3], [64, 4], [128, 5]]) {
    const rom = makeRom(banks, seed), rp = path.join(tmp, `r${banks}.gb`);
    fs.writeFileSync(rp, rom);
    const out = path.join(tmp, 'o' + banks); fs.mkdirSync(out);
    execFileSync(path.join(cdir, 'romgen'), ['-t', 'My Game', rp, 'GAME'], { cwd: out, stdio: 'pipe' });
    const js = T.packRom(rom, { prefix: 'GAME', title: 'My Game' });
    const cfiles = fs.readdirSync(out).sort();
    assert.deepStrictEqual(js.map(f => f.name).sort(), cfiles, 'file list ' + banks);
    for (const f of js) assert(Buffer.compare(Buffer.from(f.bytes), fs.readFileSync(path.join(out, f.name))) === 0, `${banks} banks: ${f.name} differs`);
  }
  ok('romgen output byte-identical to C (5 ROM sizes)');

  const sav = new Uint8Array(8192).map((_, i) => (i % 13 < 8 ? 0 : i & 255));
  const sp = path.join(tmp, 'a.sav'); fs.writeFileSync(sp, sav);
  const av = path.join(tmp, 'ZELDASAV.8xv');
  execFileSync(path.join(cdir, 'convertsav'), [sp, av], { stdio: 'pipe' });
  assert.deepStrictEqual(Buffer.from(T.appvarToSav(fs.readFileSync(av)).sav), Buffer.from(sav));   // C-made appvar read by JS
  const jsav = path.join(tmp, 'JSSAV.8xv'); fs.writeFileSync(jsav, T.savToAppvar(sav, 'JSSAV', true));
  const back = path.join(tmp, 'back.sav'); execFileSync(path.join(cdir, 'convertsav'), [jsav, back], { stdio: 'pipe' });
  assert.deepStrictEqual(fs.readFileSync(back), Buffer.from(sav));                                  // JS-made appvar read by C
  ok('convertsav interop both directions');
}
console.log('all passed');
