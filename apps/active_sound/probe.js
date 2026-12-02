'use strict';
/*
 * probe.js - Active Sound's audio probe (0.7.0, akakingj/myapp-id7): finds out, in one run with the car parked,
 * whether BMW's app overlay channel (OAPGenericOverlay, the one channel meant to sound on top of CarPlay) can take
 * live sound written straight into its SmartX endpoint - no BMW player in between, so a short delay - and records
 * everything as one text for QR codes (CLG2, as AK Cluster Info's logs; tools/decode_logs.py reads it).
 *
 *  1 survey, read only: the media config's overlay lines, ALSA / SmartX names in /etc, /dev/shm/smartx_*,
 *    audio processes, AudioManager sources, sinks and connections
 *  2 connect OAPGenericOverlay -> MediaSink_Front (only when it exists once and nobody uses it), the shm again
 *  3 per candidate endpoint: the PCM tool's --probe, then a quiet test tone (550 Hz, 6 s, -18 dBFS) - the person in
 *    the car presses Heard / Music lower, the log has the times
 *  4 control: the same tone as a WAV file through BMW's player (playFile) on the overlay instance
 *  (0.8.7, the owner's: the run went on to the next tone before he could say he heard one) after each tone it waits for
 *    the answer - Heard or Not heard, ASK_MS at most (no answer: logged so) - and the tones last TONE_S (10 s)
 *
 * 0.8.0 (after the G20's run of 30.11.2026): one mono tone - the overlay channel is 24 kHz mono
 * (Media_Overlay_Converter_Source_CF_24_MONO), so 0.7.0's left / right / both sounded the same; the tool's loader
 * and file are logged first (0.1.0-0.1.1 asked for /lib64/ld-linux-x86-64.so.2, which the unit lacks: spawn ENOENT);
 * shm names without their _p_connection / _p_ringbuffer ends; the release waits until the connection is gone.
 *  5 STOP, disconnect the probe's own connection (nothing else), the shm once more
 *
 * Nothing is written to the car; the only audio routing changed is the probe's own overlay connection, ended at the
 * end (also when a step fails).
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const zlib = require('zlib');

const COMMAND = 'org.genivi.am.commandinterface.CommandControl';
const PLAYER = 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer';
const INSTANCE = 'OapGenericOverlay';
const SOURCE = 'OAPGenericOverlay';
const SINK = 'MediaSink_Front';
const T = 2200;
const RATE = 48000;
const TONE_S = 10;                       // (0.8.7: 6 s before - over before the person in the car found the button)
const ASK_MS = 30000;                     // (0.8.7) after each tone: the answer waited for this long at most
const AMP = 0.125;                       // -18 dBFS
const MAX_LINES = 700;
const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const CHUNK = 560;                        // base45 characters per code (version <= 15 at level M holds 600)

const ok = (r) => r && (r.amError === 'E_OK' || r.amError === 0);
const idOk = (n) => Number.isInteger(n) && n > 0 && n <= 65535;
const linkId = (c) => (c.mainConnectionID === undefined ? c.connectionID : c.mainConnectionID);
const live = (c) => c.connectionState !== 'CS_DISCONNECTED' && c.connectionState !== 4;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (v, n) => { let s; try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch (e) { s = String(v); } return s && s.length > (n || 200) ? s.slice(0, n || 200) + '...' : s; };

/** S16LE stereo, the same on both channels: 550 Hz for `secs` with 20 ms fades. */
function toneBuffer(secs) {
    const n = Math.round(secs * RATE), buf = Buffer.alloc(n * 4), fade = Math.round(0.02 * RATE);
    for (let i = 0, o = 0; i < n; i++, o += 4) {
        const env = Math.min(1, i / fade, (n - 1 - i) / fade);
        const v = Math.round(Math.sin(2 * Math.PI * 550 * i / RATE) * AMP * env * 32767);
        buf.writeInt16LE(v, o); buf.writeInt16LE(v, o + 2);
    }
    return buf;
}
/** The ELF loader a binary asks for (PT_INTERP), or a reason. */
function loaderOf(file) {
    try {
        const fd = fs.openSync(file, 'r'), b = Buffer.alloc(2048);
        const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
        const m = /\/lib(?:64)?\/ld-linux[\w.-]*/.exec(b.slice(0, n).toString('latin1'));
        return m ? m[0] : 'no loader path found';
    } catch (e) { return e.code || e.message; }
}
function wavFile(pcm) {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8, 'ascii');
    h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
    h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36, 'ascii'); h.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([h, pcm]);
}

/** Bytes as base45 (RFC 9285), as AK Cluster Info's logs.js. */
function base45(buf) {
    let out = '';
    for (let i = 0; i < buf.length; i += 2) {
        if (i + 1 < buf.length) {
            const n = buf[i] * 256 + buf[i + 1];
            out += ALNUM[n % 45] + ALNUM[Math.floor(n / 45) % 45] + ALNUM[Math.floor(n / 2025)];
        } else out += ALNUM[buf[i] % 45] + ALNUM[Math.floor(buf[i] / 45)];
    }
    return out;
}
/** The texts of the QR codes for a log: "CLG2 <id> <n>/<count> <base45 of the deflated text>." */
function qrTexts(text) {
    const z = base45(zlib.deflateSync(Buffer.from(text, 'utf8'), { level: 9 }));
    const id = Date.now().toString(36).slice(-5).toUpperCase(), n = Math.max(1, Math.ceil(z.length / CHUNK));
    const out = [];
    for (let i = 0; i < n; i++) out.push('CLG2 ' + id + ' ' + (i + 1) + '/' + n + ' ' + z.slice(i * CHUNK, (i + 1) * CHUNK) + '.');
    return out;
}

class AudioProbe {
    /** opts: { signals, log, dataDir, helper (PCM tool path), version, onStep(text), spawn, wait } */
    constructor(opts) {
        const o = opts || {};
        this.signals = o.signals; this.log = o.log || console; this.dataDir = o.dataDir || null;
        this.helper = o.helper || '/var/opt/mgu-sound-pcm/current/mgu-sound-pcm';
        this.version = o.version || '';
        this.onStep = o.onStep || (() => {});
        this.spawn = o.spawn || cp.spawn;
        this.wait = o.wait || delay;
        this.etc = o.etc || '/etc'; this.shm = o.shm || '/dev/shm'; this.proc = o.proc || '/proc';
        this.mediaConfig = o.mediaConfig || '/etc/mediaconfig/mediaapp_config_hu.xml';
        this.tmp = o.tmp || '/tmp';
        this.busy = false; this.lines = []; this.t0 = 0; this.step = '';
        this.am = null; this.player = null; this.owner = null; this.playerError = null;
        this.asking = null; this.heardNow = false; this.answers = []; this.askMs = o.askMs || ASK_MS;
    }
    out(s) { if (this.lines.length < MAX_LINES) this.lines.push(s); }
    at() { return ((Date.now() - this.t0) / 1000).toFixed(1); }
    say(step) { this.step = step; this.out('[' + this.at() + ' s] ' + step); this.onStep(step); }
    /** The person in the car: what they hear, with the tone that was playing. */
    mark(what) {
        if (!this.busy) return;
        this.out('[' + this.at() + ' s] MARK ' + what + ' (during: ' + (this.step || '-') + ')');
        if (what === 'HEARD') this.heardNow = true;
        // (0.8.7) the answer to the question after a tone
        if (this.asking && (what === 'HEARD' || what === 'NOT HEARD')) { const a = this.asking; this.asking = null; a.done(what); }
    }
    /** (0.8.7) Whether the tone just played was heard: Heard during it counts; else asked, ASK_MS at most. */
    async ask(what) {
        let answer;
        if (this.heardNow) answer = 'HEARD';
        else {
            this.say('Did you hear it? Press Heard or Not heard (' + Math.round(this.askMs / 1000) + ' s) - ' + what);
            answer = await new Promise((resolve) => {
                let timer = null;
                this.asking = { done: (x) => { clearTimeout(timer); resolve(x); } };
                timer = setTimeout(() => { if (this.asking) { this.asking = null; resolve('NO ANSWER'); } }, this.askMs);
            });
        }
        this.heardNow = false;
        this.answers.push(what + ': ' + answer);
        this.out('[' + this.at() + ' s] ANSWER ' + what + ': ' + answer);
        return answer;
    }

    // ---------- 1 survey (read only) ----------
    readText(file, max) {
        try { const st = fs.statSync(file); if (!st.isFile() || st.size > (max || 1 << 20)) return null; return fs.readFileSync(file, 'utf8'); }
        catch (e) { return null; }
    }
    surveyMediaConfig() {
        this.out('--- media config ---');
        try { this.out('/etc/mediaconfig: ' + fs.readdirSync(path.dirname(this.mediaConfig)).join(' ')); } catch (e) { this.out('/etc/mediaconfig: ' + (e.code || e.message)); }
        const text = this.readText(this.mediaConfig, 4 << 20);
        if (text === null) { this.out(this.mediaConfig + ': not readable'); return; }
        const ls = text.split('\n'); let n = 0;
        ls.forEach((l, i) => {
            if (n < 80 && /overlay|oapgeneric|mediaengine4/i.test(l)) {
                for (let k = Math.max(0, i - 1); k <= Math.min(ls.length - 1, i + 1) && n < 80; k++) { this.out((k + 1) + ': ' + ls[k].trim().slice(0, 220)); n++; }
            }
        });
        this.out(n ? '' : '(no overlay lines in ' + ls.length + ' lines)');
    }
    /** ALSA / SmartX names in the config files under /etc: { names, overlay } */
    surveyAlsa() {
        this.out('--- ALSA / SmartX in ' + this.etc + ' ---');
        const names = new Set(), files = [];
        let seen = 0, hits = 0;
        const walk = (dir, depth) => {
            let ents; try { ents = fs.readdirSync(dir); } catch (e) { return; }
            for (const e of ents) {
                if (++seen > 6000) return;
                const p = path.join(dir, e);
                let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
                if (st.isDirectory() && depth < 5) walk(p, depth + 1);
                else if (st.isFile() && st.size < 512 * 1024 && /asound|alsa|smartx|audio|\.conf$/i.test(p)) {
                    const t = this.readText(p, 512 * 1024);
                    if (!t || !/smartx/i.test(t)) continue;
                    files.push(p);
                    (t.match(/smartx[:_]([A-Za-z0-9_]{3,80})/gi) || []).forEach((m) => names.add(m.replace(/^smartx[:_]/i, '')));
                    t.split('\n').forEach((l) => { if (hits < 50 && /overlay/i.test(l)) { this.out(p + ': ' + l.trim().slice(0, 200)); hits++; } });
                }
            }
        };
        walk(this.etc, 0);
        this.out('files with smartx (' + files.length + '): ' + files.slice(0, 30).join(' '));
        const list = Array.from(names).sort();
        this.out('smartx names (' + list.length + '): ' + list.slice(0, 120).join(' '));
        return { names: list, overlay: list.filter((n) => /overlay/i.test(n)) };
    }
    shmList(label) {
        let ents = [];
        try { ents = fs.readdirSync(this.shm).filter((n) => /smartx|audio|overlay/i.test(n)); } catch (e) { this.out('shm ' + label + ': ' + (e.code || e.message)); return []; }
        this.out('shm ' + label + ' (' + ents.length + '): ' + ents.sort().join(' '));
        return ents;
    }
    procs() {
        const seen = {};
        let ds = [];
        try { ds = fs.readdirSync(this.proc).filter((d) => /^\d+$/.test(d)); } catch (e) { this.out('procs: ' + (e.code || e.message)); return; }
        ds.forEach((d) => {
            let c = ''; try { c = fs.readFileSync(path.join(this.proc, d, 'comm'), 'utf8').trim(); } catch (_) { return; }
            if (/audio|media|smartx|carplay|nme|cinemo|sound|pulse|am_|amgr|mixer|dsp/i.test(c)) seen[c] = (seen[c] || 0) + 1;
        });
        this.out('audio processes: ' + Object.keys(seen).sort().map((k) => k + (seen[k] > 1 ? 'x' + seen[k] : '')).join(' '));
    }
    async call(p, m, a) { return this.signals.call(p, m, a || {}, T); }
    async list(method, key) {
        const r = await this.call(this.am, method);
        const k = ok(r) && [key, 'listConnections', 'listMainConnections'].find((x) => Array.isArray(r[x]));
        if (!k) throw new Error('AudioManager ' + method + ': ' + short(r, 120));
        return r[k];
    }
    async audioManager(label) {
        const src = await this.list('getListMainSources', 'listMainSources');
        const snk = await this.list('getListMainSinks', 'listMainSinks');
        const con = await this.list('getListMainConnections', 'listMainConnections');
        const sname = (id) => (src.find((s) => s.sourceID === id) || {}).name || id;
        const kname = (id) => (snk.find((s) => s.sinkID === id) || {}).name || id;
        const avail = (x) => { const a = x.availability; const v = a && (a.availability !== undefined ? a.availability : a); return v === 'A_AVAILABLE' || v === 1 ? '' : '(' + short(v, 20) + ')'; };
        if (label === 'start') {
            this.out('sources (' + src.length + '): ' + src.map((s) => s.name + ':' + s.sourceID + avail(s)).join(' '));
            this.out('sinks (' + snk.length + '): ' + snk.map((s) => s.name + ':' + s.sinkID + avail(s)).join(' '));
        }
        this.out('connections ' + label + ': ' + con.filter(live).map((c) => linkId(c) + ' ' + sname(c.sourceID) + '>' + kname(c.sinkID) + ' ' + short(c.connectionState, 16)).join(', '));
        return { src, snk, con };
    }

    // ---------- 2 the probe's own overlay connection ----------
    async connect(am) {
        const s = am.src.filter((x) => x.name === SOURCE), k = am.snk.filter((x) => x.name === SINK);
        if (s.length !== 1 || !idOk(s[0].sourceID)) throw new Error(SOURCE + ' not found (' + s.length + ')');
        if (k.length !== 1 || !idOk(k[0].sinkID)) throw new Error(SINK + ' not found (' + k.length + ')');
        if (am.con.some((c) => c.sourceID === s[0].sourceID && live(c))) throw new Error(SOURCE + ' is in use (Active Sound overlay output or another app): stop it first');
        let reply;
        try { reply = await this.call(this.am, 'connect', { sourceID: s[0].sourceID, sinkID: k[0].sinkID }); }
        catch (e) { throw new Error('connect unconfirmed: ' + (e.message || e)); }
        this.out('connect ' + SOURCE + ':' + s[0].sourceID + ' > ' + SINK + ':' + k[0].sinkID + ': ' + short(reply, 160));
        if (!ok(reply) || !idOk(reply.mainConnectionID) || am.con.some((c) => linkId(c) === reply.mainConnectionID)) throw new Error('AudioManager refused the connection');
        this.owner = { id: reply.mainConnectionID, source: s[0].sourceID, sink: k[0].sinkID };
    }
    async release() {
        if (this.player && this.fileStarted) {
            for (const action of ['PRESS', 'RELEASE']) { try { await this.call(this.player, 'sendButtonEvent', { button: 'STOP', action }); } catch (_) { /* best effort */ } }
        }
        if (!this.owner) return;
        try {
            const con = await this.list('getListMainConnections', 'listMainConnections');
            if (con.some((c) => linkId(c) === this.owner.id && live(c))) {
                const r = await this.call(this.am, 'disconnect', { mainConnectionID: this.owner.id });
                this.out('disconnect ' + this.owner.id + ': ' + short(r, 120));
                // 0.7.0 still listed it right after E_OK: wait until AudioManager drops it (up to 2 s)
                let gone = false;
                for (let i = 0; i < 10 && !gone; i++) {
                    await this.wait(200);
                    gone = !(await this.list('getListMainConnections', 'listMainConnections')).some((c) => linkId(c) === this.owner.id && live(c));
                }
                this.out('own connection ' + this.owner.id + (gone ? ' gone after ' : ' STILL LISTED after ') + this.at() + ' s');
            } else this.out('own connection ' + this.owner.id + ' already gone');
        } catch (e) { this.out('release: ' + (e.message || e)); }
        this.owner = null;
    }

    // ---------- 3 tone into an endpoint through the PCM tool ----------
    runTool(args, input, ms) {
        return new Promise((resolve) => {
            let child, outText = '', errText = '', done = false;
            const fin = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out: outText.trim().split('\n').slice(-3).join(' | ').slice(0, 300), err: errText.trim().slice(0, 300) }); };
            try { child = this.spawn(this.helper, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: -1, out: '', err: 'spawn: ' + e.message }); }
            const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch (_) { /* gone */ } fin('timeout'); }, ms);
            child.stdout.on('data', (d) => { outText += d; if (outText.length > 4000) outText = outText.slice(-2000); });
            child.stderr.on('data', (d) => { errText += d; if (errText.length > 2000) errText = errText.slice(-1000); });
            child.on('error', (e) => { errText += 'error: ' + e.message; fin(-1); });
            child.on('close', (code) => fin(code));
            child.stdin.on('error', () => { /* the tool quit */ });
            if (input) child.stdin.end(input); else child.stdin.end();
        });
    }
    async tone(device) {
        const pr = await this.runTool(['--probe', device], null, 4000);
        this.out('probe ' + device + ': exit ' + pr.code + (pr.out ? ' out ' + pr.out : '') + (pr.err ? ' err ' + pr.err : ''));
        if (pr.code !== 0) return false;
        this.heardNow = false;
        this.say('TONE ' + device + ': 550 Hz (' + TONE_S + ' s) - press Heard when you hear it');
        const r = await this.runTool([device], toneBuffer(TONE_S), TONE_S * 1000 + 5000);
        this.out('tone ' + device + ': exit ' + r.code + (r.out ? ' out ' + r.out : '') + (r.err ? ' err ' + r.err : ''));
        if (r.code === 0) await this.ask('tone (' + device + ')');
        return r.code === 0;
    }

    // ---------- 4 control: the same tones as a file through BMW's player ----------
    async playFileTest() {
        try {
            this.player = await this.signals.proxy(PLAYER, INSTANCE);
            try { await this.signals.on(this.player, 'playbackErrorEvent', (e) => { this.playerError = e || true; }); } catch (_) { /* optional */ }
        } catch (e) { this.out('player ' + INSTANCE + ': ' + (e.message || e)); return; }
        let dir;
        try { dir = fs.mkdtempSync(path.join(this.tmp, 'active-sound-probe-')); fs.chmodSync(dir, 0o711); }
        catch (e) { this.out('test file folder: ' + e.message); return; }
        const file = path.join(dir, 'probe-tones.wav');
        try {
            fs.writeFileSync(file, wavFile(toneBuffer(TONE_S))); fs.chmodSync(file, 0o644);
            this.heardNow = false;
            this.say('FILE through BMW player: 550 Hz (' + TONE_S + ' s) - press Heard when you hear it');
            this.out('file ' + file);
            this.fileStarted = true; this.playerError = null;
            let r;
            try { r = await this.call(this.player, 'playFile', { path: file, languageCode: 0 }); } catch (e) { r = { error: e.message }; }
            this.out('playFile: ' + short(r, 160));
            for (let i = 0; i < TONE_S + 2; i++) {
                await this.wait(1000);
                let tm = null; try { tm = await this.player.getValue('currentItemTime', 1500); } catch (_) { /* optional */ }
                this.out('[' + this.at() + ' s] player time ' + short(tm, 60) + (this.playerError ? ' ERROR ' + short(this.playerError, 160) : ''));
                if (this.playerError) break;
            }
            try { const ps = await this.player.getValue('playerState', 1500); this.out('playerState ' + short(ps, 120)); } catch (_) { /* optional */ }
            await this.ask('file through BMW\'s player');
        } finally {
            for (const action of ['PRESS', 'RELEASE']) { try { await this.call(this.player, 'sendButtonEvent', { button: 'STOP', action }); } catch (_) { /* best effort */ } }
            try { fs.unlinkSync(file); } catch (_) { /* gone */ }
            try { fs.rmdirSync(dir); } catch (_) { /* gone */ }
        }
    }

    // ---------- the whole run ----------
    async run() {
        if (this.busy) return null;
        this.busy = true; this.lines = []; this.t0 = Date.now(); this.owner = null; this.fileStarted = false;
        this.asking = null; this.heardNow = false; this.answers = [];
        this.out('=== Active Sound ' + this.version + ' audio probe ===');
        this.out('at ' + new Date().toISOString() + '  uid ' + (process.getuid ? process.getuid() : '?') + '  tool ' + this.helper + (fs.existsSync(this.helper) ? '' : ' (missing)'));
        const loader = fs.existsSync(this.helper) ? loaderOf(this.helper) : '-';
        this.out('tool loader ' + loader + (loader.charAt(0) === '/' ? (fs.existsSync(loader) ? ' (present)' : ' (MISSING on this unit: the tool cannot start)') : '') +
            '  /lib/ld-linux-x86-64.so.2 ' + (fs.existsSync('/lib/ld-linux-x86-64.so.2') ? 'present' : 'missing') +
            '  /lib64 ' + (fs.existsSync('/lib64') ? 'present' : 'missing'));
        try {
            this.say('1 survey (read only)');
            this.surveyMediaConfig();
            const alsa = this.surveyAlsa();
            const shm0 = this.shmList('start');
            this.procs();
            if (!this.signals) throw new Error('no car signals in this runtime');
            this.am = await this.signals.proxy(COMMAND, '1');
            const am = await this.audioManager('start');

            this.say('2 connect ' + SOURCE + ' to ' + SINK);
            await this.connect(am);
            await this.wait(1200);
            await this.audioManager('after connect');
            const shm1 = this.shmList('after connect');
            const fresh = shm1.filter((n) => shm0.indexOf(n) < 0);
            this.out('new in shm: ' + (fresh.join(' ') || '-'));

            // candidate endpoints: overlay names from the ALSA files and from shm, then the likely spellings
            // (0.8.0: the endpoint the media config names for the overlay gateway first - the app's live overlay uses it;
            // Tencent's overlay belongs to an unavailable source and is left alone)
            const cand = [];
            const add = (n) => { if (n && cand.indexOf(n) < 0 && /overlay/i.test(n) && !/tencent/i.test(n)) cand.push(n); };
            add('Media_Overlay_Converter_Source_CF_24_MONO');
            alsa.overlay.forEach(add);
            shm1.forEach((n) => { const m = /^smartx_(.+?)_[pc]_(?:ringbuffer|connection)$/i.exec(n); if (m) add(m[1]); });
            ['OAPGenericOverlay_CF_48_STEREO', 'OapGenericOverlay_CF_48_STEREO', 'OAPGenericOverlay_CF_TS_MEDIA_OVERLAY'].forEach(add);
            this.out('candidates: ' + cand.join(' '));

            this.say('3 tones straight into the overlay endpoint (PCM tool)');
            // every candidate is probed; at most three take a tone (6 s each) - one may open and stay silent
            let played = 0;
            for (const n of cand.slice(0, 6)) {
                if (played >= 3) break;
                for (const dev of ['plug:smartx:' + n, 'smartx:' + n]) {
                    if (await this.tone(dev)) { played++; break; }
                }
            }
            this.shmList('after tones');
            this.out('tone result: ' + (played ? 'an endpoint took the tone (see MARK lines: heard?)' : 'no endpoint opened'));

            this.say('4 control: the tone as a file through BMW\'s player');
            await this.playFileTest();
        } catch (e) {
            this.out('[' + this.at() + ' s] STOPPED: ' + (e.message || e));
        } finally {
            if (this.asking) { const a = this.asking; this.asking = null; a.done('STOPPED'); }
            this.say('5 release');
            await this.release();
            try { if (this.am) await this.audioManager('end'); } catch (e) { this.out('connections end: ' + (e.message || e)); }
            this.shmList('end');
            this.out('answers: ' + (this.answers.join('; ') || 'none'));
            this.out('=== end, ' + this.at() + ' s ===');
            this.busy = false; this.step = '';
        }
        const text = this.lines.join('\n') + '\n';
        if (this.dataDir) {
            try { fs.writeFileSync(path.join(this.dataDir, 'active-sound-probe.txt'), text); } catch (e) { this.log.warn('probe file: ' + e.message); }
        }
        this.log.info('[Active Sound] audio probe done: ' + this.lines.length + ' lines');
        return text;
    }
}

module.exports = { TONE_S, ASK_MS, AudioProbe, qrTexts, toneBuffer, wavFile, base45, loaderOf };
