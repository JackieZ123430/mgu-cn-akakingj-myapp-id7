'use strict';
/*
 * ui.js - everything Active Sound draws on the centre display (1600 x 520).
 * Pure drawing from a view model; main.js decides. Touch / iDrive targets are registered
 * through G.button / cv.target (left to right, top to bottom: the order the knob walks them).
 * ASCII only: the renderer's fonts have no arrows or umlauts.
 * akakingj/myapp-id7 (0.5.0): every text goes through the kit's translation (kit/i18n.js, the Korean build's
 * catalog kit/runtime/locales/ko.tsv) before it is drawn; Hangul is kept, anything else outside ASCII is still '?'.
 */
const qrcode = require('./qr_vendor');
const E = require('./engines');
let tr = (s) => s;
try { tr = require('./kit/i18n').t; } catch (e) { /* the PC tests: English */ }

const W = 1600, H = 520;
const TABS = ['Sound', 'Engines', 'Tune', 'Phone', 'Setup', 'Probe'];
const PAGE = { SOUND: 0, ENGINES: 1, TUNE: 2, PHONE: 3, SETUP: 4, PROBE: 5 };
const TOP = 52, EDGE = 24, FOOT_Y = 452, FOOT_H = 52;

function makeUi(G) {
    const withAlpha = G.withAlpha;
    const LIT = { literal: true };
    // (myapp-id7) the iDrive 7 skin (setting "skin", the Car profile's): as the kit's own panels and lists draw it -
    // no cards, values on the black under a fine divider, flat tiles with a fine frame, the selection in the focus
    // gradient, regular-weight text in normal case, square corners. Classic draws as the original. Set by draw().
    let SK = false;
    const cap = (s) => (SK ? s : String(s).toUpperCase());
    const R = (r) => (SK ? Math.min(3, r) : r);
    function ascii(v) { return String(tr(String(v === undefined || v === null ? '' : v))).replace(/[^\x20-\x7e\u00b7\u3131-\u318e\uac00-\ud7a3]/g, '?'); }
    function fit(cv, value, size, width, opts) {
        const o = Object.assign({}, opts || {}, LIT);
        let s = ascii(value);
        if (cv.textWidth(s, size, o) <= width) return s;
        while (s.length > 1 && cv.textWidth(s + '...', size, o) > width) s = s.slice(0, -1);
        return s.trim() + '...';
    }
    function label(cv, text, x, y, size, color, width, opts) {
        const o = Object.assign({}, opts || {}, LIT);
        if (SK && o.font === 'bold') { o.font = 'label'; o.spacing = 0; }
        return cv.text(width ? fit(cv, text, size, width, o) : ascii(text), x, y, size, color, o);
    }
    function card(cv, x, y, w, h, fill) {
        if (SK) { cv.fillRect(x, y, w, 1, withAlpha('#ffffff', 0.16)); return; }
        cv.roundRect(x, y, w, h, 14, fill || withAlpha('#b4bccc', 0.07));
    }
    /** A tile (engine, tuning row): classic a rounded card; iDrive 7 flat with a fine frame, the selected one in the focus gradient. */
    function tile(cv, t, x, y, w, h, r, on) {
        const S = t.sel || t.accent;
        if (SK) {
            if (on) G.focusFill(cv, t, x, y, w, h, 2, 1);
            else { cv.roundRect(x, y, w, h, 3, withAlpha('#ffffff', 0.04)); cv.strokeRoundRect(x, y, w, h, 3, 1.5, t.line || withAlpha('#ffffff', 0.3)); }
            return;
        }
        cv.roundRect(x, y, w, h, r, on ? withAlpha(S, 0.28) : withAlpha('#b4bccc', 0.07));
        if (on) cv.strokeRoundRect(x, y, w, h, r, 2, S);
    }
    function btn(cv, t, x, w, text, run, opts) { return G.button(cv, t, x, FOOT_Y, w, FOOT_H, text, run, Object.assign({ key: text }, opts || {})); }

    /* ---------------- Sound ---------------- */
    function tach(cv, t, vm, cx, cy, r) {
        const p = vm.profile, max = p.redline * 1.06;
        const ang = (v) => -135 + 270 * Math.max(0, Math.min(1, v / max));
        cv.arc(cx, cy, r - 18, r, -135, 135, t.track, { round: true });
        cv.arc(cx, cy, r - 18, r, ang(p.redline), 135, withAlpha(t.crit, 0.45), { round: true });
        const step = p.redline > 10000 ? 2000 : 1000;
        for (let v = 0; v <= max; v += step) {
            const a = ang(v) * Math.PI / 180, x0 = cx + Math.sin(a) * (r - 30), y0 = cy - Math.cos(a) * (r - 30);
            const x1 = cx + Math.sin(a) * (r - 44), y1 = cy - Math.cos(a) * (r - 44);
            cv.line(x0, y0, x1, y1, 3, v >= p.redline ? t.crit : t.tick);
            const lx = cx + Math.sin(a) * (r - 66), ly = cy - Math.cos(a) * (r - 66) + 7;
            if (v > 0) cv.text(String(v / 1000), lx, ly, 18, v >= p.redline ? t.crit : t.dim, { align: 'center', literal: true });
        }
        const live = vm.audible;
        if (vm.rpm > 1) cv.arc(cx, cy, r - 18, r, -135, ang(vm.rpm), vm.rpm >= p.redline * 0.97 ? t.crit : live ? t.accent2 : t.dim, { round: true });
        cv.text(vm.running ? String(Math.round(vm.rpm / 10) * 10) : '--', cx, cy + 12, 78, live ? t.text : t.dim, { align: 'center', font: SK ? 'light' : 'bold', literal: true });
        cv.text(SK ? 'rpm' : 'RPM', cx, cy + 48, SK ? 22 : 20, t.dim, { align: 'center', font: SK ? 'label' : 'bold', spacing: SK ? 0 : 3, literal: true });
        // load bar
        const bw = 180, bx = cx - bw / 2, by = cy + 78;
        cv.roundRect(bx, by, bw, 12, R(6), t.track);
        if (vm.running) cv.roundRect(bx, by, Math.max(12, bw * vm.load), 12, R(6), t.sel || t.accent);
        cv.text(tr(SK ? 'Load' : 'LOAD') + ' ' + (vm.running ? Math.round(vm.load * 100) + ' %' : '--'), cx, by + 40, SK ? 20 : 18, t.dim,
            { align: 'center', font: SK ? 'label' : 'bold', spacing: SK ? 0 : 2, literal: true });
    }
    function statusRow(cv, t, x, y, w, name, value, state) {
        const c = state === 'ok' ? '#3ddc97' : state === 'warn' ? t.warn : state === 'bad' ? t.crit : t.dim;
        cv.circle(x + 8, y - 7, 6, c);
        label(cv, name, x + 26, y, 20, t.dim, 220);
        label(cv, value, x + 250, y, 21, t.text, w - 260);
    }
    function drawSound(cv, t, vm, a) {
        card(cv, EDGE, TOP, 600, FOOT_Y - TOP - 14);
        tach(cv, t, vm, EDGE + 300, TOP + 228, 196);
        const x = EDGE + 624, w = W - EDGE - x;
        card(cv, x, TOP, w, FOOT_Y - TOP - 14);
        label(cv, cap(tr(vm.profile.group)) + '  -  ' + cap(E.spec(vm.profile)), x + 28, TOP + 40, SK ? 20 : 16, t.dim, w - 56, { font: 'bold', spacing: 2 });
        label(cv, vm.profile.name, x + 28, TOP + 88, 42, t.text, w - 56, { font: 'bold' });
        label(cv, vm.profile.desc, x + 28, TOP + 126, 21, t.dim, w - 56);
        cv.fillRect(x + 28, TOP + 150, w - 56, 1, withAlpha('#ffffff', 0.12));
        const rows = vm.rows;
        rows.forEach((r, i) => statusRow(cv, t, x + 28, TOP + 194 + i * 46, w - 56, r.name, r.value, r.state));
        // footer
        let fx = EDGE;
        fx += btn(cv, t, fx, 300, vm.on ? 'Sound: on' : 'Sound: off', a.toggle, { primary: vm.on }) + 16;
        fx += btn(cv, t, fx, 170, '< Prev', a.prev) + 12;
        fx += btn(cv, t, fx, 170, 'Next >', a.next) + 28;
        fx += btn(cv, t, fx, 120, 'Vol -', a.volDown) + 12;
        if (cv.own) cv.text(Math.round(vm.volume * 100) + ' %', fx + 60, FOOT_Y + 35, 24, t.text, { align: 'center', font: SK ? 'label' : 'bold', literal: true });
        fx += 132;
        btn(cv, t, fx, 120, 'Vol +', a.volUp);
        if (!cv.own) label(cv, 'Volume ' + Math.round(vm.volume * 100) + ' %', EDGE + 624 + 28, TOP + 376, 18, t.dim, 400);
    }

    /* ---------------- Engines ---------------- */
    function drawEngines(cv, t, vm, a) {
        const cols = 5, gap = 10, cw = (W - 2 * EDGE - (cols - 1) * gap) / cols, ch = 70;
        E.PROFILES.forEach((p, i) => {
            const c = i % cols, r = Math.floor(i / cols), x = EDGE + c * (cw + gap), y = TOP + r * (ch + 8);
            const on = p.id === vm.profile.id, S = t.sel || t.accent;
            tile(cv, t, x, y, cw, ch, 14, on);
            const tuned = vm.cfg.tune && vm.cfg.tune[p.id];
            label(cv, p.name, x + 16, y + 31, SK ? 22 : 21, on && SK ? '#ffffff' : t.text, cw - 32, { font: 'bold' });
            label(cv, E.spec(p), x + 16, y + 57, 16, on && SK ? withAlpha('#ffffff', 0.75) : t.dim, tuned ? cw - 100 : cw - 32);
            if (tuned) label(cv, SK ? 'Tuned' : 'TUNED', x + cw - 16, y + 57, SK ? 16 : 14, on && SK ? '#ffffff' : t.accent2 || t.warn, 80, { align: 'right', font: 'bold', spacing: 1 });
            if (cv.target) cv.target(x, y, cw, ch, () => a.pick(p.id), 'ENG_' + p.id);
        });
        let fx = EDGE;
        fx += btn(cv, t, fx, 300, vm.on ? 'Sound: on' : 'Sound: off', a.toggle, { primary: vm.on }) + 16;
        fx += btn(cv, t, fx, 170, '< Prev', a.prev) + 12;
        btn(cv, t, fx, 170, 'Next >', a.next);
        label(cv, 'Tap an engine. It changes on the car and on a linked phone.', W - EDGE, FOOT_Y + 34, 18, t.dim, 760, { align: 'right' });
    }

    /* ---------------- Tune ---------------- */
    function pct(v) { return Math.round(v * 100) + ' %'; }
    function drawTune(cv, t, vm, a) {
        const keys = E.tuneKeys(vm.profile), tune = vm.tune || {}, S = t.sel || t.accent;
        const cols = 2, rowsPer = Math.ceil(keys.length / cols), gap = 16;
        const cw = (W - 2 * EDGE - gap) / cols, rh = Math.min(64, Math.floor((FOOT_Y - TOP - 12) / Math.max(1, rowsPer)));
        keys.forEach((c, i) => {
            const col = Math.floor(i / rowsPer), row = i % rowsPer;
            const x = EDGE + col * (cw + gap), y = TOP + row * rh, v = tune[c.key] === undefined ? 1 : tune[c.key];
            // (iDrive 7: a list row, a fine line over it as the kit's tables)
            if (SK) cv.fillRect(x, y, cw, 1, withAlpha(t.line || '#ffffff', 0.7)); else cv.roundRect(x, y, cw, rh - 8, 12, withAlpha('#b4bccc', 0.07));
            label(cv, c.name, x + 18, y + 25, 20, t.text, 230, { font: 'bold' });
            label(cv, c.desc, x + 18, y + 47, 14, t.dim, 300);
            // bar: 0..200 %, mark at 100 %
            const bx = x + 340, bw = cw - 340 - 210, by = y + 22;
            cv.roundRect(bx, by, bw, 12, R(6), t.track);
            if (v > 0) cv.roundRect(bx, by, Math.max(12, bw * v / E.TUNE_MAX), 12, R(6), v === 1 ? withAlpha(S, 0.6) : S);
            cv.fillRect(bx + bw / 2 - 1, by - 5, 2, 22, withAlpha('#ffffff', 0.5));
            label(cv, v === 0 ? 'Off' : pct(v), bx + bw / 2, by + 36, 14, v === 1 ? t.dim : t.text, 120, { align: 'center', font: 'bold' });
            G.button(cv, t, x + cw - 196, y + 6, 88, rh - 20, '-', () => a.tuneStep(c.key, -1), { key: 'T-' + c.key });
            G.button(cv, t, x + cw - 100, y + 6, 88, rh - 20, '+', () => a.tuneStep(c.key, 1), { key: 'T+' + c.key });
        });
        let fx = EDGE;
        fx += btn(cv, t, fx, 170, '< Prev', a.prev) + 12;
        fx += btn(cv, t, fx, 170, 'Next >', a.next) + 16;
        fx += btn(cv, t, fx, 220, 'Reset sound', a.tuneReset) + 24;
        label(cv, 'Tuning: ' + vm.profile.name + '  -  100 % = as designed, saved per engine', W - EDGE, FOOT_Y + 34, 18, t.dim, W - EDGE - fx, { align: 'right' });
    }

    /* ---------------- Phone ---------------- */
    function qr(cv, t, link, x, y, size) {
        let code = null;
        if (link) try { code = qrcode(0, 'M'); code.addData(link); code.make(); } catch (_) { code = null; }
        cv.roundRect(x, y, size, size, R(14), code ? '#ffffff' : withAlpha('#000000', 0.45));
        if (!code) { cv.text(tr('NO LINK'), x + size / 2, y + size / 2, 22, t.warn, { align: 'center', font: 'bold', literal: true }); return; }
        const n = code.getModuleCount(), quiet = 3, cell = Math.floor(size / (n + quiet * 2)), span = cell * (n + quiet * 2);
        const ox = x + Math.floor((size - span) / 2), oy = y + Math.floor((size - span) / 2);
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
            if (code.isDark(r, c)) cv.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell, '#05070a');
    }
    function drawPhone(cv, t, vm) {
        const ph = vm.phone, size = 330;
        card(cv, EDGE, TOP, size + 48, FOOT_Y + FOOT_H - TOP);
        qr(cv, t, ph.listening ? ph.link : null, EDGE + 24, TOP + 22, size);
        label(cv, ph.listening ? 'Scan with the phone camera' : 'Phone server not running', EDGE + 24 + size / 2, TOP + size + 60, 18,
            ph.listening ? t.text : t.warn, size, { align: 'center' });
        const x = EDGE + size + 72, w = W - EDGE - x;
        card(cv, x, TOP, w, FOOT_Y + FOOT_H - TOP);
        label(cv, SK ? 'Engine sound from your phone' : 'ENGINE SOUND FROM YOUR PHONE', x + 28, TOP + 40, SK ? 22 : 16, t.dim, w - 56, { font: 'bold', spacing: 2 });
        const steps = [
            { ok: ph.listening, text: ph.listening ? 'App listens on port ' + ph.port : 'Port ' + ph.port + ': ' + (ph.error || 'starting') },
            { ok: ph.net.ready, warn: !ph.net.known, text: ph.net.ready ? 'Car Wi-Fi port open (mgu-sound-net)' : ph.net.known ? 'Port helper: ' + (ph.net.error || 'waiting') : 'Port helper mgu-sound-net not running - install it in MGU Store' },
            { ok: ph.connected, warn: !ph.connected, text: ph.connected ? 'Phone connected' : 'Phone on the car Wi-Fi, scan the code, keep the page open' },
            { ok: ph.connected, warn: true, text: 'On the phone: tap START SOUND. CarPlay or Bluetooth audio plays it in the car' },
        ];
        steps.forEach((s, i) => {
            const y = TOP + 92 + i * 56, c = s.ok ? '#3ddc97' : s.warn ? t.warn : t.crit;
            cv.circle(x + 44, y - 8, 16, withAlpha(c, 0.18));
            cv.text(String(i + 1), x + 44, y, 20, c, { align: 'center', font: SK ? 'label' : 'bold', literal: true });
            label(cv, s.text, x + 76, y, 22, s.ok ? t.text : t.dim, w - 110);
        });
        label(cv, ph.link, x + 28, TOP + 340, 18, t.dim, w - 56);
        label(cv, 'The phone makes the sound itself (same synthesizer). The car only sends rpm and load.', x + 28, TOP + 380, 18, t.dim, w - 56);
        label(cv, 'No data for 1.5 s: the phone fades out. Keep the volume moderate.', x + 28, TOP + 410, 18, t.dim, w - 56);
    }

    /* ---------------- Probe (0.7.0): the audio probe, its marks and its QR codes ---------------- */
    function qrAlnum(cv, text, x, y, size) {
        let code = null;
        try { code = qrcode(0, 'M'); code.addData(text, 'Alphanumeric'); code.make(); } catch (_) { code = null; }
        cv.fillRect(x, y, size, size, '#ffffff');
        if (!code) return;
        const n = code.getModuleCount(), quiet = 4, cell = Math.floor(size / (n + quiet * 2)), span = cell * (n + quiet * 2);
        const ox = x + Math.floor((size - span) / 2), oy = y + Math.floor((size - span) / 2);
        for (let r = 0; r < n; r++) {
            let start = -1;
            for (let c = 0; c <= n; c++) {
                const dark = c < n && code.isDark(r, c);
                if (dark && start < 0) start = c;
                if (!dark && start >= 0) { cv.fillRect(ox + (start + quiet) * cell, oy + (r + quiet) * cell, (c - start) * cell, cell, '#000000'); start = -1; }
            }
        }
    }
    function drawProbe(cv, t, vm, a) {
        const p = vm.probe || {};
        if (p.codes && p.codes.length && !p.busy) {
            const size = 440, k = Math.min(p.index || 0, p.codes.length - 1);
            qrAlnum(cv, p.codes[k], EDGE + 8, TOP + 4, size);
            const x = EDGE + size + 48, w = W - EDGE - x;
            card(cv, x, TOP, w, FOOT_Y - TOP - 8);
            label(cv, 'Probe log', x + 28, TOP + 44, 26, t.text, w - 56, { font: 'bold' });
            label(cv, 'Code ' + (k + 1) + ' / ' + p.codes.length + ': photograph every code', x + 28, TOP + 86, 22, t.accent2 || t.text, w - 56);
            // the log's own lines, as they are (English; a word-by-word translation garbled them)
            (p.summary || []).slice(0, 7).forEach((l, i) => {
                let s2 = String(l).replace(/[^\x20-\x7e]/g, '?');
                while (s2.length > 1 && cv.textWidth(s2, 18, LIT) > w - 56) s2 = s2.slice(0, -2);
                cv.text(s2, x + 28, TOP + 132 + i * 34, 18, t.dim, LIT);
            });
            btn(cv, t, x, 200, '< Prev', () => a.probeCode(-1), { key: 'P_PREV' });
            btn(cv, t, x + 216, 200, 'Next >', () => a.probeCode(1), { key: 'P_NEXT' });
            btn(cv, t, W - EDGE - 260, 260, 'Run again', a.probeStart, { key: 'P_AGAIN' });
            return;
        }
        card(cv, EDGE, TOP, W - 2 * EDGE, FOOT_Y - TOP - 8);
        if (p.busy) {
            label(cv, 'Probe running: ' + (p.elapsed || 0) + ' s', EDGE + 28, TOP + 46, 26, t.text, W - 2 * EDGE - 56, { font: 'bold' });
            label(cv, p.step || '', EDGE + 28, TOP + 100, 24, t.accent2 || t.text, W - 2 * EDGE - 56);
            label(cv, 'After each tone the probe waits for your answer: Heard or Not heard (30 s at most). Say where in the chat (front, rear, all speakers).', EDGE + 28, TOP + 150, 20, t.dim, W - 2 * EDGE - 56);
            (p.marks || []).slice(-5).forEach((m, i) => label(cv, m, EDGE + 28, TOP + 200 + i * 32, 18, t.dim, W - 2 * EDGE - 56));
            btn(cv, t, EDGE, 360, 'Heard', a.probeHeard, { key: 'P_HEARD' });
            // (0.8.7) the answer after a tone: the run waits for it
            btn(cv, t, EDGE + 376, 360, 'Not heard', a.probeNotHeard, { key: 'P_NOTHEARD' });
            btn(cv, t, EDGE + 752, 360, 'Music lower', a.probeDucked, { key: 'P_DUCK' });
            return;
        }
        label(cv, 'Audio probe: can the head unit play live sound on top of CarPlay?', EDGE + 28, TOP + 46, 26, t.text, W - 2 * EDGE - 56, { font: 'bold' });
        [
            'Park. Optional: play music on CarPlay at a low volume, to hear whether it gets quieter.',
            '1 reads the audio setup (read only)  2 connects BMW\'s app overlay channel  3 a quiet live test tone (PCM tool)',
            '4 the same tone as a file through BMW\'s player  5 ends its own connection. A few minutes.',
            'After each tone it waits for you: Heard or Not heard. Music lower when the music drops. The result comes as QR codes.',
            vm.probeNote || '',
        ].forEach((l, i) => label(cv, l, EDGE + 28, TOP + 100 + i * 40, 20, i === 4 ? t.warn : t.dim, W - 2 * EDGE - 56));
        btn(cv, t, EDGE, 360, 'Start probe', a.probeStart, { key: 'P_START' });
    }

    /* ---------------- Setup ---------------- */
    function setRow(cv, t, y, name, value, note, text, run, key, opts) {
        label(cv, name, EDGE + 28, y, 22, t.text, 300, { font: 'bold' });
        label(cv, value, EDGE + 340, y, 22, t.accent2 || t.text, 300, { font: 'bold' });
        label(cv, note, EDGE + 640, y, 18, t.dim, 640);
        G.button(cv, t, W - EDGE - 230, y - 33, 210, 46, text, run, Object.assign({ key }, opts || {}));
    }
    function drawSetup(cv, t, vm, a) {
        card(cv, EDGE, TOP, W - 2 * EDGE, FOOT_Y + FOOT_H - TOP);
        const c = vm.cfg, OUT = { phone: 'Phone', overlay: 'Head unit overlay', car: 'Head unit (PCM)', both: 'Phone + head unit' };
        const R = (i) => TOP + 46 + i * 58;
        setRow(cv, t, R(0), 'Character', c.character === 'detailed' ? 'Detailed' : 'Subtle (factory ASD)',
            c.character === 'detailed' ? 'Full exhaust sound with crackle and rasp' : 'Low engine orders only, underneath, grows with load', 'Change', a.nextCharacter, 'S_CHAR');
        setRow(cv, t, R(1), 'Sound output', OUT[vm.output || c.output] || c.output,
            (vm.output || c.output) === 'overlay' ? (vm.ovPcm ? 'Live on top of CarPlay: BMW overlay channel, PCM tool (24 kHz mono)'
                : 'On top of CarPlay through BMW\'s player - live needs the PCM tool') :
            vm.huAvailable ? 'Head unit via ' + vm.huBackend + ' (only while no music plays there)' : 'Phone, or head unit overlay', 'Change', a.nextOutput, 'S_OUT');
        // (myapp-id7) the settings "redline" / "maxTorque", the Car profile's where it sets them
        setRow(cv, t, R(2), 'Real redline', c.realRedline + ' rpm' + (c.redlineAuto ? ' (Auto)' : ''),
            c.redlineHeld ? 'Set in Car profile: Engine\'s top rpm' : 'Your engine\'s top rpm. Auto: diesel 5000, petrol 7000', 'Change', a.nextRedline, 'S_RED');
        setRow(cv, t, R(3), 'Max torque', c.maxTorque + ' Nm' + (c.torqueAuto ? ' (Auto)' : ''),
            c.torqueHeld ? 'Set in Car profile: Torque gauge up to' : 'Full load at this torque. Auto: 400 Nm', 'Change', a.nextTorque, 'S_TQ');
        setRow(cv, t, R(4), 'Demo drive WAV', vm.exporting ? 'Rendering...' : vm.exportText ? 'Saved' : '30 s, ' + vm.profile.short,
            vm.exportText || 'Writes active-sound-<engine>.wav to the app data folder', 'Export', a.exportWav, 'S_WAV', { busy: vm.exporting });
        const ht = vm.huTest || {};
        setRow(cv, t, R(5), 'Head unit test', ht.busy ? 'Checking...' : ht.text ? 'Done' : 'Read only',
            ht.lines ? 'Result below, also in active-sound-hu-report.json' : ht.text || 'Lists BMW media sources, checks which one Active Sound could use', 'Test', a.huTest, 'S_HUT', { busy: ht.busy });
        cv.fillRect(EDGE + 28, TOP + 366, W - 2 * EDGE - 56, 1, withAlpha('#ffffff', 0.12));
        if (ht.lines) {
            // head unit test result in full, wrapped (source lists can be long)
            const words = [], maxW = W - 2 * EDGE - 56;
            ht.lines.forEach((ln) => {
                let cur = '';
                String(ln).split(' ').forEach((w) => {
                    const next = cur ? cur + ' ' + w : w;
                    if (cur && cv.textWidth(ascii(next), 16, LIT) > maxW) { words.push(cur); cur = '    ' + w; } else cur = next;
                });
                words.push(cur);
            });
            words.slice(0, 4).forEach((ln, i) => label(cv, ln, EDGE + 28, TOP + 390 + i * 22, 16, i === 0 ? t.text : t.dim, maxW));
        } else {
            label(cv, 'Load = torque / max torque. Engine off or no fresh rpm for 5 s: silence. Original synthesized sounds, no recordings.', EDGE + 28, TOP + 396, 17, t.dim, W - 2 * EDGE - 56);
        }
    }

    function draw(cv, t, vm, a) {
        SK = !!(t && t.skin === 'idrive7');
        cv.clear(t.bg);
        if (vm.page === PAGE.SOUND) drawSound(cv, t, vm, a);
        else if (vm.page === PAGE.ENGINES) drawEngines(cv, t, vm, a);
        else if (vm.page === PAGE.TUNE) drawTune(cv, t, vm, a);
        else if (vm.page === PAGE.PHONE) drawPhone(cv, t, vm, a);
        else if (vm.page === PAGE.PROBE) drawProbe(cv, t, vm, a);
        else drawSetup(cv, t, vm, a);
        const badges = [vm.demo ? { text: 'DEMO', color: t.warn } : null, vm.audible ? { text: 'LIVE', color: '#3ddc97' } : null];
        G.frame(cv, t, TABS, vm.page, badges);
        if (vm.notice) {      // toast in the free part of the tab bar, between the tabs and the badges
            const cx = 1000, w = Math.min(640, cv.textWidth(ascii(vm.notice), 19, LIT) + 48);
            cv.roundRect(cx - w / 2, 3, w, 30, R(15), withAlpha(t.sel || t.accent, 0.25));
            label(cv, vm.notice, cx, 24, 19, t.text, w - 32, { align: 'center' });
        }
        return cv;
    }
    return { draw, ascii };
}

module.exports = { makeUi, TABS, PAGE, W, H };
