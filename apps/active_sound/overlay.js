'use strict';
/*
 * overlay.js - Active Sound on the head unit through BMW's own app audio channel "OapGenericOverlay".
 *
 * Found on the G21 (MGU, 29.11.2026): the OAP sources OAPGenericMedia / -Interrupt / -Overlay are
 * available, and /etc/mediaconfig/mediaapp_config_hu.xml maps OapGenericOverlay to MediaEngine4 with
 * connection format CF_TS_MEDIA_OVERLAY - a channel meant to sound on top of the current media
 * (CarPlay keeps playing). Its only input is BMW's MediaPlayer (playFile, no raw PCM), so this module
 * serves the live engine sound as an endless WAV stream on loopback and asks the player to play that
 * URL (or, as a fallback, a named pipe). Whether the media engine accepts a stream, and with how much
 * delay, is what the car has to show; every step is reported.
 *
 * Safety as in Equalizer's bmw_music.js: OAPGenericOverlay must exist once and not be in use; only the
 * connection AudioManager confirmed for this process is disconnected (after STOP); nothing else is
 * touched. The stream is paced by the clock (short lead), so the player cannot run far ahead.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const COMMAND = 'org.genivi.am.commandinterface.CommandControl';
const PLAYER = 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer';
const INSTANCE = 'OapGenericOverlay';
const SOURCE = 'OAPGenericOverlay';
const SINK = 'MediaSink_Front';
const PORT = 18886;
const RATE = 48000;
const LEAD_MS = 80;
const TICK_MS = 10;
const T = 2200;
const SIZED = 10 * 60 * RATE * 4;     // 'url-sized': 10 minutes announced
const OBSERVE_MS = 2500;             // how long an attempt must run without a player error

const ok = (r) => r && (r.amError === 'E_OK' || r.amError === 0);
const playerOk = (r) => r && (r.EntError === 'OK' || r.EntError === 0 || r.EntError === undefined && !r.error);
const id = (n) => Number.isInteger(n) && n > 0 && n <= 65535;
const linkId = (c) => (c.mainConnectionID === undefined ? c.connectionID : c.mainConnectionID);
const live = (c) => c.connectionState !== 'CS_DISCONNECTED' && c.connectionState !== 4;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** WAV header for an endless stream (sizes at their maximum, as live streams do). */
function streamHeader(rate, dataBytes) {
    const h = Buffer.alloc(44), data = dataBytes || 0xFFFFFFFF - 36;
    h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(data + 36, 4); h.write('WAVE', 8, 'ascii');
    h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
    h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36, 'ascii'); h.writeUInt32LE(data, 40);
    return h;
}

class OverlayOutput {
    /**
     * signals: ctx.signals; render(n) -> Buffer of n S16LE stereo frames at 48 kHz;
     * opts: { log, onState, port, wait, tmp, modes, execFile, testWav() -> Promise<Buffer>, report(obj) }
     */
    constructor(signals, render, opts) {
        const o = opts || {};
        this.signals = signals; this.render = render;
        this.log = o.log || console; this.onState = o.onState || (() => {});
        this.port = o.port === undefined ? PORT : o.port;
        this.wait = o.wait || delay; this.tmp = o.tmp || '/tmp';
        // Car test 0.5.1: the player never fetched the http URL (ITEM_UNPLAYABLE, then silence), so local
        // paths come first. A mode only counts when the player demonstrably reads or its clock runs.
        this.modes = o.modes || ['fifo', 'file', 'file-uri', 'file-data', 'url', 'url-sized'];
        this.dataDir = o.dataDir || null;
        this.testWav = o.testWav || null; this.report = o.report || (() => {});
        this.execFile = o.execFile || cp.execFile;
        this.token = crypto.randomBytes(8).toString('hex');
        this.am = null; this.player = null; this.run = null; this.uncertain = false;
        this.status = 'off'; this.detail = '';
        this.stats = { clients: 0, served: 0, firstByteMs: null, playerTime: null };
    }
    state(status, detail) { this.status = status; this.detail = detail || ''; this.onState({ status, detail: this.detail }); }
    playing() { return !!this.run; }
    url() { return 'http://127.0.0.1:' + this.run.port + '/engine-' + this.token + '.wav'; }
    call(p, m, a) { return this.signals.call(p, m, a || {}, T); }
    async proxies() {
        if (!this.am) this.am = await this.signals.proxy(COMMAND, '1');
        if (!this.player) {
            const p = await this.signals.proxy(PLAYER, INSTANCE);
            try { await this.signals.on(p, 'playbackErrorEvent', (e) => { if (this.run) this.run.playerError = e || true; }); } catch (_) { /* optional */ }
            this.player = p;
        }
    }
    async list(method, key) {
        const r = await this.call(this.am, method);
        const k = ok(r) && [key, 'listConnections', 'listMainConnections'].find((x) => Array.isArray(r[x]));
        if (!k) throw new Error('AudioManager: ' + method + ' unavailable');
        return r[k];
    }
    /** Start: stream server, connect, playFile. Resolves when the player was asked to play. */
    start() {
        if (this.run) return Promise.resolve(true);
        if (this.uncertain) { this.state('error', 'Overlay connect unconfirmed earlier; restart the app'); return Promise.resolve(false); }
        const run = { t0: 0, produced: 0, res: null, server: null, timer: null, owner: null, startedAt: Date.now(), playerError: null };
        this.run = run;
        this.stats = { clients: 0, served: 0, firstByteMs: null, playerTime: null };
        return this.begin(run).then(() => true, (e) => { this.fail(run, String(e.message || e)); return false; });
    }
    async begin(run) {
        this.state('connecting', 'Starting overlay stream');
        await this.proxies();
        const src = await this.list('getListMainSources', 'listMainSources');
        const snk = await this.list('getListMainSinks', 'listMainSinks');
        const s = src.filter((x) => x.name === SOURCE), k = snk.filter((x) => x.name === SINK);
        if (s.length !== 1 || !id(s[0].sourceID)) throw new Error(SOURCE + ' not found');
        if (k.length !== 1 || !id(k[0].sinkID)) throw new Error(SINK + ' not found');
        const before = await this.list('getListMainConnections', 'listMainConnections');
        if (before.some((c) => c.sourceID === s[0].sourceID && live(c))) throw new Error(SOURCE + ' is already used by another app');
        if (this.run !== run) return;
        this.state('connecting', 'Connecting ' + SOURCE + ' to the front speakers (on top of the media)');
        let reply;
        try { reply = await this.call(this.am, 'connect', { sourceID: s[0].sourceID, sinkID: k[0].sinkID }); }
        catch (_) { this.uncertain = true; throw new Error('Overlay connect unconfirmed'); }
        if (!ok(reply) || !id(reply.mainConnectionID) || before.some((c) => linkId(c) === reply.mainConnectionID))
            throw new Error('AudioManager refused the overlay connection' + (reply && reply.amError ? ' (' + reply.amError + ')' : ''));
        run.owner = { id: reply.mainConnectionID, source: s[0].sourceID, sink: k[0].sinkID };
        if (this.run !== run) return;
        // Try the inputs one after the other and keep the first one the player plays for OBSERVE_MS without
        // a playbackErrorEvent. Every attempt is recorded (requests the player made, bytes read, error).
        const rep = { at: new Date().toISOString(), connection: run.owner.id, attempts: [] };
        const isFile = (m) => m.indexOf('file') === 0;
        for (const mode of this.modes) {
            if (this.run !== run) return;
            if (isFile(mode) && !this.testWav) continue;
            if (mode === 'file-data' && !this.dataDir) continue;
            const at = { mode, requests: [], bytes: 0 }, served0 = this.stats.served;
            rep.attempts.push(at); run.attempt = at; run.playerError = null;
            this.state('connecting', 'Trying input ' + mode);
            let target;
            try {
                if (mode === 'fifo') target = await this.openFifo(run);
                else if (isFile(mode)) {
                    const file = await this.writeTestFile(run, mode === 'file-data' ? this.dataDir : null);
                    target = mode === 'file-uri' ? 'file://' + file : file;
                } else target = await this.listen(run, mode === 'url-sized' ? SIZED : 0);
            } catch (e) { at.result = 'input failed: ' + e.message; continue; }
            at.target = target;
            run.fileStarted = true;
            let played;
            try { played = await this.call(this.player, 'playFile', { path: target, languageCode: 0 }); } catch (e) { played = { error: e.message }; }
            at.playFile = JSON.stringify(played).slice(0, 160);
            if (!playerOk(played)) { at.result = 'refused'; this.closeInput(run); continue; }
            // proof of playback: bytes read from our stream/pipe, or the player's clock moving
            let proof = false;
            for (let t = 0; t < OBSERVE_MS && this.run === run && !run.playerError && !proof; t += 500) {
                await this.wait(500);
                at.bytes = (this.stats.served - served0) * 4;
                at.playerTime = await this.playerTime();
                proof = (!isFile(mode) && run.res && at.bytes > 0) || (at.playerTime !== null && at.playerTime > 0);
            }
            try { const ps = await this.player.getValue('playerState', 1500); at.playerState = JSON.stringify(ps).slice(0, 120); } catch (_) { /* optional */ }
            if (run.playerError || !proof) {
                at.result = run.playerError ? 'playback error' : 'silent (player did not read, clock stood still)';
                if (run.playerError) at.error = typeof run.playerError === 'object' ? JSON.stringify(run.playerError).slice(0, 300) : String(run.playerError);
                await this.stopPlayer();
                this.closeInput(run);
                await this.wait(300);
                continue;
            }
            at.result = 'playing';
            run.mode = mode;
            this.report(rep);
            this.log.info('[Active Sound] overlay attempts: ' + JSON.stringify(rep.attempts));
            this.state('playing', isFile(mode)
                ? 'Overlay test file plays (6 s, ' + mode + ') - live input not accepted, see report'
                : 'Overlay: BMW player plays the live stream (' + mode + ')');
            this.watch(run);            // runs until stop(); start() resolves now
            return;
        }
        this.report(rep);
        this.log.info('[Active Sound] overlay attempts: ' + JSON.stringify(rep.attempts));
        throw new Error('BMW player did not play any input (' + rep.attempts.map((a) => a.mode + ': ' + a.result).join(', ') + ')');
    }
    async playerTime() {
        try { const tm = await this.player.getValue('currentItemTime', 1500); return tm && Number.isFinite(tm.elapsed) ? tm.elapsed : null; }
        catch (_) { return null; }
    }
    async stopPlayer() {
        for (const action of ['PRESS', 'RELEASE']) {
            try { await this.call(this.player, 'sendButtonEvent', { button: 'STOP', action }); } catch (_) { /* best effort */ }
        }
    }
    /** Finite WAV test file (6 s of engine sound) in a world-readable temp folder. */
    async writeTestFile(run, base) {
        const wav = await this.testWav();
        const dir = fs.mkdtempSync(path.join(base || this.tmp, 'active-sound-'));
        fs.chmodSync(dir, 0o711);
        const file = path.join(dir, 'engine-test.wav');
        fs.writeFileSync(file, wav); fs.chmodSync(file, 0o644);
        run.dir = dir; run.file = file;
        return file;
    }
    /** Loopback HTTP server: one endless WAV, paced by the clock. */
    listen(run, sized) {
        return new Promise((resolve, reject) => {
            const server = http.createServer((req, res) => {
                const a = String(req.socket.remoteAddress || '');
                if (run.attempt && run.attempt.requests.length < 12)
                    run.attempt.requests.push([req.method, req.url.replace(this.token, '<t>'), req.headers.range || '', String(req.headers['user-agent'] || '').slice(0, 60)].join(' '));
                if (!/^(::ffff:)?127\.0\.0\.1$|^::1$/.test(a) || req.url.indexOf('/engine-' + this.token + '.wav') !== 0) {
                    res.writeHead(404); return res.end();
                }
                if (this.run !== run) { res.writeHead(503); return res.end(); }
                const head = { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'Connection': 'close', 'Accept-Ranges': 'none' };
                if (sized) head['Content-Length'] = String(44 + sized);
                if (req.method === 'HEAD') { res.writeHead(200, head); return res.end(); }
                this.stats.clients++;
                if (run.res) { try { run.res.end(); } catch (_) { /* replaced */ } }   // the player reconnected
                res.writeHead(200, head);
                res.write(streamHeader(RATE, sized));
                run.res = res; run.t0 = Date.now(); run.produced = 0;
                if (this.stats.firstByteMs === null) this.stats.firstByteMs = Date.now() - run.startedAt;
                res.on('close', () => { if (run.res === res) run.res = null; });
            });
            server.on('error', reject);
            server.listen(run.server === undefined || run.server === null ? this.port : 0, '127.0.0.1', () => {
                run.server = server; run.port = server.address().port;
                run.timer = setInterval(() => this.pump(run), TICK_MS);
                resolve(this.url());
            });
        });
    }
    /** Fallback: a named pipe in /tmp, written with the same clock pacing once the player opens it. */
    openFifo(run) {
        const dir = fs.mkdtempSync(path.join(this.tmp, 'active-sound-'));
        fs.chmodSync(dir, 0o711);
        const fifo = path.join(dir, 'engine.wav');
        return new Promise((resolve, reject) => {
            this.execFile('mkfifo', ['-m', '0644', fifo], { timeout: 2000 }, (err) => {
                if (err) return reject(new Error('mkfifo failed: ' + err.message));
                run.dir = dir; run.fifo = fifo;
                const gen = run.inputGen = (run.inputGen || 0) + 1;
                // opening for write blocks until the player opens it for reading: do it asynchronously
                fs.open(fifo, 'w', (e, fd) => {
                    run.fifoPending = false;
                    if (e || this.run !== run || run.inputGen !== gen) { if (!e) fs.close(fd, () => {}); return; }
                    const res = fs.createWriteStream(null, { fd });
                    res.on('error', () => { if (run.res === res) run.res = null; });
                    res.write(streamHeader(RATE, SIZED));
                    run.res = res; run.t0 = Date.now(); run.produced = 0; this.stats.clients++;
                    if (this.stats.firstByteMs === null) this.stats.firstByteMs = Date.now() - run.startedAt;
                });
                run.fifoPending = true;
                run.timer = setInterval(() => this.pump(run), TICK_MS);
                resolve(fifo);
            });
        });
    }
    closeInput(run) {
        clearInterval(run.timer); run.timer = null;
        run.inputGen = (run.inputGen || 0) + 1;
        // a writer still waiting for a reader would block a worker thread forever: open the read side once
        if (run.fifoPending && run.fifo) {
            try { fs.closeSync(fs.openSync(run.fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)); } catch (_) { /* gone */ }
        }
        run.fifo = null;
        if (run.res) { try { run.res.end(); } catch (_) { /* gone */ } run.res = null; }
        if (run.server) { try { run.server.close(); } catch (_) { /* closed */ } run.server = null; }
        if (run.dir) {
            try { fs.unlinkSync(path.join(run.dir, 'engine.wav')); } catch (_) { /* gone */ }
            try { fs.unlinkSync(path.join(run.dir, 'engine-test.wav')); } catch (_) { /* gone */ }
            try { fs.rmdirSync(run.dir); } catch (_) { /* gone */ }
            run.dir = null;
        }
    }
    pump(run) {
        if (this.run !== run || !run.res) return;
        const due = Math.floor((Date.now() - run.t0 + LEAD_MS) / 1000 * RATE);
        let want = due - run.produced;
        if (want > RATE / 4) { run.produced = due - RATE / 50; want = RATE / 50; }
        while (want > 0) {
            const n = Math.min(960, want);
            try { run.res.write(this.render(n)); } catch (_) { run.res = null; return; }
            run.produced += n; want -= n; this.stats.served += n;
        }
    }
    /** Every second: player error, own connection still there, player position. */
    async watch(run) {
        while (this.run === run) {
            await this.wait(1000);
            if (this.run !== run) return;
            try {
                if (run.playerError) throw new Error('BMW player reports a playback error' + (typeof run.playerError === 'object' ? ' ' + JSON.stringify(run.playerError).slice(0, 80) : ''));
                if (run.mode && run.mode.indexOf('file') === 0 && Date.now() - run.startedAt > 12000) throw new Error('Test file played; the live stream was not accepted (see overlay report)');
                const links = await this.list('getListMainConnections', 'listMainConnections');
                if (!links.some((c) => linkId(c) === run.owner.id && live(c))) throw new Error('Overlay connection was ended by the car');
                try {
                    const t = await this.player.getValue('currentItemTime', 1500);
                    this.stats.playerTime = t && Number.isFinite(t.elapsed) ? t.elapsed : null;
                } catch (_) { this.stats.playerTime = null; }
            } catch (e) { return this.fail(run, String(e.message || e)); }
        }
    }
    fail(run, msg) {
        if (this.run !== run) return;
        this.log.warn('[Active Sound] overlay: ' + msg);
        this.stop().then(() => this.state('error', msg));
    }
    async stop() {
        const run = this.run;
        if (!run) return;
        this.run = null;
        this.closeInput(run);
        try {
            if (run.owner) {
                if (run.fileStarted) await this.stopPlayer();
                const links = await this.list('getListMainConnections', 'listMainConnections');
                if (links.some((c) => linkId(c) === run.owner.id && live(c))) {
                    const r = await this.call(this.am, 'disconnect', { mainConnectionID: run.owner.id });
                    if (!ok(r)) this.log.warn('[Active Sound] overlay: disconnect refused');
                }
            }
        } catch (e) { this.log.warn('[Active Sound] overlay release: ' + (e.message || e)); }
        this.state('off', '');
    }
}

module.exports = { OverlayOutput, streamHeader, PLAYER, INSTANCE, SOURCE, PORT, RATE };
