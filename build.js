// Builds ./tiboyutils.html: one self-contained file (no network, no modules) that runs from file://.
'use strict';
const fs = require('fs'), path = require('path');
const rd = p => fs.readFileSync(path.join(__dirname, p), 'utf8').replace(/<\/script/gi, '<\\/script');
const html = fs.readFileSync(path.join(__dirname, 'src/app.html'), 'utf8')
  .replace('/*__CORE__*/', () => rd('src/core.js'))
  .replace('/*__DUSB__*/', () => rd('src/dusb.js'))
  .replace('/*__STATE__*/', () => rd('src/tbstate.js'))
  .replace('/*__WASMBOY__*/', () => rd('vendor/wasmboy.wasm.iife.js'));
fs.writeFileSync(path.join(__dirname, 'tiboyutils.html'), html);
console.log('wrote tiboyutils.html (' + (html.length / 1024).toFixed(0) + ' KiB)');
