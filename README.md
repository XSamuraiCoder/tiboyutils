# tiboyutils

<img src="assets/icon.png" width="96" alt="">

One self-contained file, `tiboyutils.html`. Open it from disk (`file://`); nothing is fetched. Rebuild with `node build.js`.
Licence: GPL-3.0 (it embeds WasmBoy 0.7.1, see `vendor/WASMBOY-LICENSE`).

**Library and switching.** Drop `.gb`/`.gbc`/`.zip` files on the page. Games, saves, resume points and save states persist in browser storage.
Switching games (click, `1`-`9`, or `Q` for the previous game) stores the full emulator state of the one you leave and resumes the other exactly where it stopped.
A resume point is also stored when the page is hidden and every 30 s (Settings). `F5`/`F9` save and load a state slot (4 per game). On the on-screen pad a finger can slide between buttons while another stays held.
**Backup:** "Back up all games" writes one zip (ROM, save, resume point, slots, prefix/title); drop it on the page to restore.

**TIBoyCE.** Cartridge tab inspects the header. Package tab converts a ROM to TIBoyCE AppVars (`.8xv`, `.b83`, `.b84`, `.zip`); output is byte-identical to TIBoyCE's `romgen` (checked in `test/`).
Saves tab converts `.8xv` <-> `.sav` and loads a calculator save into the emulator (and back).

**Calculator (WebUSB).** Calculator tab: connect a TI-84 Plus CE / TI-83 Premium CE, list AppVars, send a game's ROM AppVars, send its save, pull a save from the calculator into the emulator, delete variables.
The calculator holds one ROM, so "Switch calculator to this game" backs up the installed game's save into the library, removes it, then sends the new game and its save. Needs a Chromium browser (WebUSB). Close TI Connect CE first. Existing variables of the same name are deleted and replaced.
The link protocol (`src/dusb.js`) is ported from libticalcs and tested only against a mock calculator (`test/dusb-test.js`); it has not been run against real hardware.

Tests: `node test/test.js` (set `TIBOY_C_DIR` to a built TIBoyCE `romgen`/`convertsav` checkout for the byte-identical checks), `node test/dusb-test.js`.

- **Adding a ROM** opens a small dialog first: name in the library, title shown in TIBoyCE's list, and the calculator prefix (checked live: 1–5 characters starting with a capital letter, and not already used by another game, since two games with one prefix would overwrite each other's AppVars). It shows how many AppVars and how much space the game will need. "Use defaults" takes the suggested prefix; the options to skip the dialog for the other files in a multi-file import, or to turn it off for good, are in the dialog and in Settings.

**Settings and themes.** Nine themes (a dropdown in Settings) with an optional accent colour and four text sizes; colour palettes for original Game Boy games; scanline or LCD-grid effects; turbo speed, on-screen pad size, gamepad A/B swap and keep-awake. Themes are also in the Ctrl+K search.

## Saves between the calculator and WasmBoy

- **On connect** (setting, on by default; needs the variable list), the save AppVar of every library game that is on the calculator is read and kept in the library. The app remembers the save both sides last agreed on, so it can tell who changed since: calculator only, it takes the calculator's; library only (say you played in the browser), it offers to send the stored save to the calculator; both, it asks. **Back up calculator saves** does the same on demand (for the selected game only, if the list is off).
- A save that gets replaced, by an import, a calculator copy or a restore, is kept under **Earlier saves** (last 6) with Restore and Export.
- **Import backed-up saves** (Saves tab, or drop files on the page) takes several `.sav` / `.srm` / `…SAV.8xv` files at once and matches each to its game by name (`PKMCSAV-20261215-2104.sav` goes to the game with prefix PKMC). Unmatched files go to the selected game.

## Save states (experimental)

The Calculator tab lists the state slots the calculator holds for the game (play one, or keep it in a browser slot), and `→Calc` on a browser slot sends it. **Load from calculator** / **Send to calculator** move a mid-game save state between TIBoyCE and the browser. Auto is `<prefix>StA` with `<prefix>SAV`; slot N is `<prefix>StN` with `<prefix>SvN`. TIBoyCE only writes and resumes `StA` with its "Auto save state" option on. The converter (`src/tbstate.js`) follows TIBoyCE's and WasmBoy 0.7.1's sources; the sound channels are not converted, so sound may stay quiet until the game plays a new note. It has been tested with the browser emulator and a mock calculator, not yet against TIBoyCE on a real one.

## Not losing progress

Save RAM is stored every 2 seconds, and a resume point when the page is hidden or closed. If a game that is on your calculator has progress the calculator does not have, the page asks to send it when you switch games and at your next visit. On close it can only raise the browser's own "Leave site?" prompt; if you stay, the page's question follows. It also warns while a transfer is running.

## Getting around

- **Ctrl+K** opens a search box for games and actions (play, save or load state, connect, back up saves, switch the calculator, panels, tabs).
- **[** and **]** hide or show the library and the side panel.
- Click a section heading to fold it; **?** next to the tabs shows the longer explanations.
- The library has a search box, and marks games that are on the calculator or have progress it does not have yet.

## Calculator tab

- **Tabs:** Game (cartridge info and packaging), Saves, Calculator, Settings (keys and the debug tools).
- **Switch calculator to this game:** backs up the installed game's save first (to the library and a file), removes it, sends the new game and its save, then checks the sizes against the calculator's list. Other games on the calculator that are not in the library are found from the list (or by typing their prefix), their saves are downloaded, and then they are removed. A save that cannot be decoded is downloaded as a raw `.8xv` and never replaces a stored save.
- **Send files…:** sends `.8xv` AppVars, or the AppVars inside a `.b84` / `.b83` / `.zip` bundle. A bundle is only a zip: TI Connect CE unpacks it and sends each AppVar, which is what this does too.
- **Variable list:** read when connecting (setting before connecting). Turn it off if the calculator stalls while listing; everything else works by name. A stalled or very slow listing can mean a damaged Archive on the calculator.
- **Verification:** after sending, with the list on, each AppVar must be present with the size that was sent (the calculator counts 2 extra bytes for its length prefix).

## Calculator protocol (DUSB)

The Calculator tab speaks TI's DUSB protocol directly over WebUSB (`src/dusb.js`, no libraries). It was written from the libticalcs/libticables sources and checked against a real TI-84 Plus CE handshake and directory trace.

- **Raw packets:** `u32 size (big endian) + u8 type + data`. Types: 1 buffer request, 2 buffer allocation, 3 data, 4 last data, 5 ack. The calculator allocates a buffer of 0x3ff, which is clamped to 1018 bytes of payload.
- **Virtual packets** ride inside raw data packets: `u32 size + u16 type + data` (ping, mode set, directory request, variable header, request-to-send, variable request, contents, delete, delay, end of transfer, error). Every raw data packet is acknowledged; the first one carries the virtual header.
- **Reads are one 64-byte packet at a time.** A browser bulk-IN read only completes when it fills or a short packet ends it, and the CE sends no zero-length packet after a packet that ends on a 64-byte boundary (libticalcs' `workaround_recv` does nothing for CE models). A larger read hangs on such a packet, which stalled directory listings part-way.
- **Writes:** after a final raw packet whose total length is a multiple of 64, a zero-length packet is sent (libticalcs `workaround_send` for CE).
- **Delay packets** (0xBB00, microseconds) are flow control: the link waits before continuing. Long operations (writing or deleting in the Archive) get a long timeout.
- **Robustness:** the link waits minutes for a calculator that goes quiet (it can be busy), retries a failed write once after clearing the endpoint, drops stale buffered bytes before each command, retries the handshake, and never resets the USB device.
- **Debugging:** every USB packet is logged to the browser console as `[usb] >> hex` and `[usb] << hex`.

## Credits and license

GPL-3.0 (see `LICENSE`). The emulator is [WasmBoy](https://github.com/torch2424/wasmboy) (GPL-3.0, vendored in `vendor/`; `build.js` patches two bugs in it: its own input handler overwriting the page's buttons, and a second frame loop surviving pause). Icons are Google's [Material Icons](https://github.com/marella/material-icons) (Apache-2.0). The AppVar and save-state formats follow [TIBoyCE](https://github.com/calc84maniac/tiboyce) by calc84maniac. No ROMs are included; use games you own.
