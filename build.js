// Builds ./tiboyutils.html: one self-contained file (no network, no modules) that runs from file://.
'use strict';
const fs = require('fs'), path = require('path');
const rd = p => fs.readFileSync(path.join(__dirname, p), 'utf8').replace(/<\/script/gi, '<\\/script');
// Two fixes to the vendored WasmBoy 0.7.1, applied here so vendor/ stays as published. Each must match exactly once.
function patch(text, from, to) { if (text.split(from).length !== 2) throw new Error('WasmBoy patch no longer matches: ' + from.slice(0, 60)); return text.replace(from, () => to); }
function wasmboy() {
  let lib = fs.readFileSync(path.join(__dirname, 'vendor/wasmboy.wasm.iife.js'), 'utf8');
  // 1. Its own keyboard/gamepad handling gets switched back on internally and then overwrites the page's buttons every frame.
  lib = patch(lib, 'enableDefaultJoypad(){this.isEnabled=!0;X.enable()}', 'enableDefaultJoypad(){}');
  // 2. A frame loop parked because audio is ahead survives pause(); after play() two loops run (too fast, torn frames).
  const uri = (lib.match(/data:application\/javascript;base64,[A-Za-z0-9+/=]+/g) || []).find(u => Buffer.from(u.split(',')[1], 'base64').includes('executeFrameAndCheckAudio(1024)'));
  if (!uri) throw new Error('WasmBoy worker not found');
  let w = Buffer.from(uri.split(',')[1], 'base64').toString('utf8');
  w = patch(w, 'case f.PAUSE:c.paused=!0;', 'case f.PAUSE:c.gen=(c.gen|0)+1;c.paused=!0;');
  w = patch(w, 'setTimeout(()=>{w(a);x(a,b)},', 'setTimeout((g=>()=>{if(g!==(a.gen|0))return;w(a);x(a,b)})(a.gen|0),');
  return lib.replace(uri, () => 'data:application/javascript;base64,' + Buffer.from(w, 'utf8').toString('base64'));
}
const html = fs.readFileSync(path.join(__dirname, 'src/app.html'), 'utf8')
  .replace('/*__CORE__*/', () => rd('src/core.js'))
  .replace('/*__DUSB__*/', () => rd('src/dusb.js'))
  .replace('/*__STATE__*/', () => rd('src/tbstate.js'))
  .replace('/*__MICONS__*/', () => fs.readFileSync(path.join(__dirname, 'vendor/material-icons.woff2')).toString('base64'))
  .replace('/*__WASMBOY__*/', () => wasmboy().replace(/<\/script/gi, '<\\/script'));
fs.writeFileSync(path.join(__dirname, 'tiboyutils.html'), html);
console.log('wrote tiboyutils.html (' + (html.length / 1024).toFixed(0) + ' KiB)');
