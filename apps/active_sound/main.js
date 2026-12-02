'use strict';
/*
 * Active Sound - active sound design for iDrive 7 (MGU).
 *
 * The real engine speed and torque drive a virtual engine: 21 synthesized engine sounds
 * (inline-6, V8, V10, V12, rotary, boxer, six diesels, electric, turbine ...), each tunable
 * (pops, bangs, bass, rasp, turbo, blow-off, engine brake ...). The sound is made
 * where a speaker can be reached:
 *   - Phone (default): the phone page (QR code) synthesizes the sound and plays it; with
 *     CarPlay or Bluetooth audio it comes out of the car speakers.
 *   - Head unit: live PCM through the Equalizer DSP into aplay / ffmpeg (default ALSA device),
 *     only where those players exist; BMW audio routing is never changed.
 * Read-only vehicle signals; nothing is written to the car.
 *
 * akakingj/myapp-id7 (0.5.0): the real redline and the full-load torque are settings that follow the Car profile
 * (Engine's top rpm / Torque gauge up to); Auto: the engine profile's redline (kit/engine.js), 400 Nm.
 * 0.8.0: the head unit overlay plays live through the PCM tool into BMW's overlay channel (hu_route.js OverlayRoute),
 * on top of CarPlay; BMW's player with a live stream only where the tool cannot; no 6 s test file as engine sound.
 * The phone route is sent ahead by the setting "phoneLead" (lead.js) to make up for the CarPlay / Bluetooth delay.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');
const Engine = require('./kit/engine');
const E = require('./engines');
const M = require('./mapping');
const { LivePlayer, exportDrive } = require('./player');
const { HuRoute, OverlayRoute } = require('./hu_route');
const { Lead } = require('./lead');
const { OverlayOutput } = require('./overlay');
const { AudioProbe, qrTexts } = require('./probe');
const { WebServer } = require('./web-server');
const { makeUi, PAGE, W, H } = require('./ui');

const OUTPUTS = ['phone', 'overlay', 'car', 'both'];
const OUT_NAME = { phone: 'phone', overlay: 'head unit overlay', car: 'head unit', both: 'phone + head unit' };
const CHARACTERS = ['subtle', 'detailed'];
const VOLUME_STEP = 0.05;
const CONFIG_FILE = 'active-sound.json';

function loadConfig(dir, log) {
    const cfg = { profile: E.DEFAULT, on: false, volume: 0.6, output: 'phone',
        tune: {}, character: 'subtle' };
    try {
        const v = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'));
        if (v && typeof v === 'object') {
            if (typeof v.profile === 'string' && E.PROFILES.some((p) => p.id === v.profile)) cfg.profile = v.profile;
            if (typeof v.on === 'boolean') cfg.on = v.on;
            if (typeof v.volume === 'number' && v.volume >= 0 && v.volume <= 1) cfg.volume = v.volume;
            if (OUTPUTS.indexOf(v.output) >= 0) cfg.output = v.output;
            if (CHARACTERS.indexOf(v.character) >= 0) cfg.character = v.character;
            // (realRedline / maxTorque of 0.4.x's file: settings now, that follow the Car profile)
            if (v.tune && typeof v.tune === 'object') {
                E.PROFILES.forEach((p) => {
                    const t = E.cleanTune(p, v.tune[p.id]);
                    if (Object.keys(t).length) cfg.tune[p.id] = t;
                });
            }
        }
    } catch (e) { if (e.code !== 'ENOENT') log.warn('config: ' + e.message); }
    return cfg;
}
function saveConfig(dir, cfg, log) {
    const file = path.join(dir, CONFIG_FILE), tmp = file + '.tmp-' + process.pid;
    // (myapp-id7) no { recursive: true }: the head unit's Node 8.16.2 takes it as a mode, and mkdir of the existing
    // data folder then throws EEXIST - the settings were never saved there (the repository's #114)
    try { try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; } fs.writeFileSync(tmp, JSON.stringify(cfg)); fs.renameSync(tmp, file); }
    catch (e) { log.warn('config save: ' + e.message); }
}

mgu.run({
    async start(ctx) {
        const log = ctx.log;
        const cfg = loadConfig(ctx.dataDir, log);
        // the engine type (diesel / petrol) for the Auto redline rides on Car's Vehicle2 watch
        const engine = new Engine({ settings: ctx.settings, dataDir: ctx.dataDir, log });
        const car = new Car(ctx, ['rpm', 'speed', 'torque', 'accel'], { [Engine.SIGNAL[0]]: engine.handlers() }, { pollMs: 3000 });
        // the mapping's real engine: setting "redline" (0 = Auto: the profile's) and "maxTorque" (0 = Auto: 400 Nm)
        const realCfg = () => {
            const tq = ctx.settings.get('maxTorque');
            return { realIdle: M.DEFAULTS.realIdle, realRedline: engine.redline(),
                maxTorque: typeof tq === 'number' && tq > 0 ? Math.round(tq) : M.DEFAULTS.maxTorque };
        };
        const ui = makeUi(G);
        let page = PAGE.SOUND, notice = null, noticeAt = 0, dirty = true;
        let target = { running: false, rpm: 0, load: 0, reason: 'Starting', demo: false };
        let exporting = false, exportText = '';
        let huRetryAt = 0, huStopAt = 0, ovRetryAt = 0, ovStopAt = 0;

        const say = (text) => { notice = text; noticeAt = Date.now(); dirty = true; };
        const profile = () => E.get(cfg.profile);
        const tuneOf = (id) => cfg.tune[id || cfg.profile] || {};
        const save = () => { saveConfig(ctx.dataDir, cfg, log); dirty = true; };
        // head-unit output only where a player exists; otherwise the phone is the output, whatever is stored
        let huBackend = null;
        // overlay needs only BMW's player; the PCM route needs the helper tool
        const output = () => (cfg.output === 'overlay' ? (ctx.signals ? 'overlay' : 'phone') : huBackend || cfg.output === 'phone' ? cfg.output : 'phone');
        const wantsHu = () => output() === 'car' || output() === 'both';
        // demo data (no car answering) only makes a sound when the user asked for demo data
        const demoAudible = () => ctx.settings.get('demo') === 'on';
        const sounding = () => cfg.on && target.running && (!target.demo || demoAudible());

        const route = ctx.signals ? new HuRoute(ctx.signals, { dataDir: ctx.dataDir }) : null;
        let huTest = { busy: false, text: '' };
        const player = new LivePlayer({ profile: profile(), tune: tuneOf(), route, log, onState: (s) => {
            if (s.status === 'error') say('Head unit audio: ' + s.detail);
            log.info('head unit audio ' + s.status + (s.detail ? ': ' + s.detail : ''));
            dirty = true;
        } });
        player.setCharacter(cfg.character);
        huBackend = player.backend();
        // 0.8.0: the overlay live through the PCM tool (only the tool's route: no aplay / ffmpeg here)
        const ovRoute = ctx.signals ? new OverlayRoute(ctx.signals, { dataDir: ctx.dataDir }) : null;
        let ovPcmFailed = '';
        const ovPlayer = new LivePlayer({ profile: profile(), tune: tuneOf(), route: ovRoute, log, find: () => null, onState: (s) => {
            if (s.status === 'error') {
                // no overlay endpoint (or the tool does not run): BMW's player with a live stream takes over
                if (/endpoint|ENOENT|EACCES/.test(s.detail)) ovPcmFailed = s.detail;
                say('Overlay: ' + s.detail);
            }
            log.info('overlay pcm ' + s.status + (s.detail ? ': ' + s.detail : ''));
            dirty = true;
        } });
        ovPlayer.setCharacter(cfg.character);
        const ovPcm = () => !!ovRoute && ovPlayer.available() && !ovPcmFailed;
        const players = [player, ovPlayer];
        const lead = new Lead();
        // live inputs only: 0.6.0-0.7.0 fell back to a 6 s test file, which then played as if it were the engine
        const overlay = ctx.signals ? new OverlayOutput(ctx.signals, (n) => player.synth.renderS16(n), { log, dataDir: ctx.dataDir,
            modes: ['fifo', 'url', 'url-sized'],
            report: (r) => { try { fs.writeFileSync(path.join(ctx.dataDir, 'active-sound-overlay-report.json'), JSON.stringify(r, null, 1)); } catch (e) { log.warn('overlay report: ' + e.message); } },
            onState: (s) => {
            if (s.status === 'error') {
                say('Overlay: ' + s.detail);
                // the player refused every input: do not hammer it every 15 s
                if (/did not play|not accepted/.test(s.detail)) ovRetryAt = Date.now() + 5 * 60000;
            }
            log.info('overlay ' + s.status + (s.detail ? ': ' + s.detail : ''));
            dirty = true;
        } }) : null;
        // 0.7.0: the audio probe (Probe tab) - the app's own outputs pause while it runs, the result comes as QR codes
        const probeView = { busy: false, step: '', elapsed: 0, marks: [], codes: null, index: 0, summary: [] };
        const probe = new AudioProbe({ signals: ctx.signals, log, dataDir: ctx.dataDir, version: (() => { try { return require('./kit/app-spec.json').version || ''; } catch (_) { return ''; } })(),
            onStep: (st) => { probeView.step = st; dirty = true; } });
        log.info('Active Sound: head unit player ' + (huBackend ? huBackend.name + ' ' + huBackend.bin : 'not found (aplay/ffmpeg missing)'));

        const actions = {
            toggle: () => { cfg.on = !cfg.on; save(); say(cfg.on ? 'Sound on: ' + profile().name : 'Sound off'); },
            pick: (id) => {
                if (!E.PROFILES.some((p) => p.id === id)) throw new Error('Unknown engine');
                if (cfg.profile === id) return;
                cfg.profile = id; players.forEach((x) => x.setProfile(profile(), tuneOf())); save(); say(profile().name);
            },
            /** Set tuning values for the current engine: { key: 0..2 }. */
            tune: (values) => {
                const p = profile(), merged = Object.assign({}, tuneOf(), values);
                const t = E.cleanTune(p, merged);
                if (Object.keys(t).length) cfg.tune[p.id] = t; else delete cfg.tune[p.id];
                players.forEach((x) => x.setTune(t)); save();
            },
            tuneStep: (key, d) => {
                const cur = tuneOf()[key] === undefined ? 1 : tuneOf()[key];
                actions.tune({ [key]: Math.max(0, Math.min(E.TUNE_MAX, cur + d * E.TUNE_STEP)) });
            },
            tuneReset: () => { delete cfg.tune[cfg.profile]; players.forEach((x) => x.setTune(null)); save(); say(profile().name + ': tuning reset'); },
            next: () => actions.pick(E.step(cfg.profile, 1)),
            prev: () => actions.pick(E.step(cfg.profile, -1)),
            volume: (v) => { cfg.volume = Math.round(Math.max(0, Math.min(1, v)) * 20) / 20; save(); },
            volUp: () => actions.volume(cfg.volume + VOLUME_STEP),
            volDown: () => actions.volume(cfg.volume - VOLUME_STEP),
            nextOutput: () => {
                const usable = OUTPUTS.filter((o) => o === 'phone' || (o === 'overlay' ? !!ctx.signals : !!huBackend));
                cfg.output = usable[(usable.indexOf(output()) + 1) % usable.length]; huRetryAt = 0; ovRetryAt = 0; ovPcmFailed = ''; save();
                if (cfg.output === 'overlay') say(ovPcm() ? 'Head unit overlay: live on top of CarPlay through the PCM tool' : 'Head unit overlay: on top of CarPlay through BMW\'s player');
            },
            nextCharacter: () => actions.character(cfg.character === 'subtle' ? 'detailed' : 'subtle'),
            character: (c) => {
                if (CHARACTERS.indexOf(c) < 0) throw new Error('Unknown character');
                cfg.character = c; players.forEach((x) => x.setCharacter(c)); save();
                say(c === 'subtle' ? 'Subtle: low engine orders underneath, like a factory ASD' : 'Detailed: full exhaust sound');
            },
            huTest: () => {
                if (huTest.busy) return;
                if (!route) { huTest.text = 'No AudioManager access in this runtime'; return; }
                huTest = { busy: true, text: '', lines: null }; dirty = true;
                const canProbe = !!huBackend && huBackend.route;
                route.discover(canProbe ? (d) => player.probe(d) : null).then((r) => {
                    const file = path.join(ctx.dataDir, 'active-sound-hu-report.json');
                    try { fs.writeFileSync(file, JSON.stringify(r, null, 1)); } catch (e) { log.warn('hu report: ' + e.message); }
                    const cand = r.candidates.map((c) => c.source + (c.present ? (c.available ? (c.endpoint ? (c.endpoint === 'ok' ? ' ok' : ' endpoint failed') : ' free') : ' unavailable') : ' missing')).join(', ');
                    huTest.text = (r.chosen ? 'Usable: ' + r.chosen : 'No usable source') + ' (' + cand + ')' +
                        (r.frontInUse.length ? '; front speakers used by ' + r.frontInUse.join(', ') : '') + (canProbe ? '' : '; mgu-sound-pcm not installed');
                    // full result on the page (the row text is cut off): candidates, front sink, every source
                    huTest.lines = [
                        (r.chosen ? 'Usable: ' + r.chosen : 'No usable source') + '  -  ' + cand + (canProbe ? '' : '  -  PCM Output tool not installed'),
                        'Front speakers: ' + (r.frontSink ? (r.frontInUse.length ? 'used by ' + r.frontInUse.join(', ') : 'free') : 'MediaSink_Front not found'),
                        'Available sources (' + r.sources.filter((x) => x.available).length + '/' + r.sources.length + '): ' +
                            r.sources.filter((x) => x.available).map((x) => x.name).join(', '),
                        'Unavailable: ' + (r.sources.filter((x) => !x.available).map((x) => x.name).join(', ') || '-'),
                    ];
                    log.info('hu test: ' + huTest.text + ' - ' + r.sources.length + ' sources, report ' + file);
                }, (e) => { huTest.text = 'Test failed: ' + (e.message || e); }).then(() => { huTest.busy = false; dirty = true; });
            },
            // the settings' own values (the Car profile's, where it sets one: changed in Car profile then)
            nextRedline: () => { if (ctx.settings.held('redline')) say('Set in Car profile'); else ctx.settings.cycle('redline', 'user'); dirty = true; },
            nextTorque: () => { if (ctx.settings.held('maxTorque')) say('Set in Car profile'); else ctx.settings.cycle('maxTorque', 'user'); dirty = true; },
            probeStart: () => {
                if (probe.busy) return;
                Object.assign(probeView, { busy: true, step: 'Starting', elapsed: 0, marks: [], codes: null, index: 0, summary: [] });
                const startedAt = Date.now();
                const tick = setInterval(() => { probeView.elapsed = Math.round((Date.now() - startedAt) / 1000); dirty = true; }, 1000);
                // the app's own outputs off first: the overlay channel must be free for the probe
                const stops = [];
                if (overlay && overlay.playing()) stops.push(overlay.stop());
                players.forEach((x) => { if (x.playing()) { try { x.stop(); } catch (_) { /* stopped */ } } });
                Promise.all(stops).then(() => probe.run()).then((text) => {
                    const lines = (text || '').split('\n');
                    probeView.codes = qrTexts(text || '(no log)');
                    probeView.summary = lines.filter((l) => /tool loader|tone result|STOPPED|playFile:|ANSWER|connect OAP|STILL LISTED/.test(l)).slice(-7);
                    log.info('audio probe: ' + probeView.codes.length + ' QR codes');
                }, (e) => { probeView.codes = qrTexts('probe failed: ' + (e.stack || e)); })
                    .then(() => { clearInterval(tick); probeView.busy = false; probeView.index = 0; ovRetryAt = huRetryAt = Date.now() + 5000; dirty = true; });
            },
            probeHeard: () => { probe.mark('HEARD'); probeView.marks.push(probeView.elapsed + ' s: heard (' + (probeView.step || '').slice(0, 60) + ')'); },
            // (0.8.7) the answer after a tone: not heard
            probeNotHeard: () => { probe.mark('NOT HEARD'); probeView.marks.push(probeView.elapsed + ' s: not heard (' + (probeView.step || '').slice(0, 60) + ')'); },
            probeDucked: () => { probe.mark('MUSIC LOWER'); probeView.marks.push(probeView.elapsed + ' s: music lower'); },
            probeCode: (d) => { if (probeView.codes) probeView.index = Math.max(0, Math.min(probeView.codes.length - 1, probeView.index + d)); },
            exportWav: () => {
                if (exporting) return;
                exporting = true; exportText = ''; dirty = true;
                const p = profile();
                exportDrive(p, ctx.dataDir, tuneOf(p.id), cfg.character).then((r) => {
                    exportText = path.basename(r.file) + ' (' + Math.round(r.bytes / 1048576 * 10) / 10 + ' MB)';
                    log.info('WAV export ' + r.file + ' ' + r.bytes + ' bytes');
                    say('Saved ' + path.basename(r.file));
                }, (e) => { exportText = 'Export failed: ' + e.message; log.warn('WAV export: ' + e.stack); })
                    .then(() => { exporting = false; dirty = true; });
            },
        };
        const safe = (fn) => () => { try { fn(); } catch (e) { say(String(e.message || e)); } dirty = true; };
        const a = {};
        Object.keys(actions).forEach((k) => { a[k] = safe(actions[k]); });
        a.pick = (id) => safe(() => actions.pick(id))();
        a.tuneStep = (key, d) => safe(() => actions.tuneStep(key, d))();
        a.probeCode = (d) => safe(() => actions.probeCode(d))();

        // ---- phone link
        const server = new WebServer({
            state: () => {
                const d = car.data(), p = profile();
                const ms = ctx.settings.get('phoneLead');
                const ah = lead.ahead(target.rpm, target.load, typeof ms === 'number' ? ms : 0, p.idle, p.redline);
                return { ok: true, on: cfg.on, profile: cfg.profile, volume: cfg.volume, tune: tuneOf(), character: cfg.character,
                    rpm: Math.round(ah.rpm), load: Math.round(ah.load * 1000) / 1000,
                    running: target.running && (!target.demo || demoAudible()), demo: !!target.demo,
                    reason: target.reason, realRpm: typeof d.rpm === 'number' ? Math.round(d.rpm) : null,
                    speed: typeof d.speed === 'number' ? Math.round(d.speed) : null };
            },
            set: (body) => {
                if (typeof body.profile === 'string') actions.pick(body.profile);
                if (body.tuneReset === true) actions.tuneReset();
                if (typeof body.character === 'string' && body.character !== cfg.character) actions.character(body.character);
                if (body.tune && typeof body.tune === 'object' && !Array.isArray(body.tune)) actions.tune(body.tune);
                if (typeof body.volume === 'number' && isFinite(body.volume)) actions.volume(body.volume);
                if (typeof body.on === 'boolean' && body.on !== cfg.on) { cfg.on = body.on; save(); say(cfg.on ? 'Sound on (phone)' : 'Sound off (phone)'); }
                return { ok: true, on: cfg.on, profile: cfg.profile, volume: cfg.volume, tune: tuneOf() };
            },
        }, log);
        try { server.start(); } catch (e) { log.warn('phone server: ' + e.message); }

        // ---- 20 Hz: car -> virtual engine -> head unit player
        let lastPhone = false;
        setInterval(() => {
            const d = car.data(), was = target.running;
            target = M.map(d, profile(), realCfg());
            if (was !== target.running) dirty = true;
            const on = sounding();
            players.forEach((x) => x.set(target.rpm, target.load, on, cfg.volume));
            const now = Date.now();
            lead.push(now, target.rpm, target.load, target.running);
            // head unit overlay (BMW app channel on top of the media): live PCM first, BMW's player where the tool cannot
            const wantOv = overlay && output() === 'overlay' && on && !d.demo && !probe.busy;
            const viaPcm = ovPcm();
            if (wantOv) {
                ovStopAt = 0;
                if (viaPcm && overlay.playing()) overlay.stop();
                if (!viaPcm && ovPlayer.playing()) ovPlayer.stop();
                const busy = viaPcm ? ovPlayer.playing() : overlay.playing();
                if (!busy && now >= ovRetryAt) { ovRetryAt = now + 15000; if (viaPcm) ovPlayer.start(); else overlay.start(); }
            } else if ((overlay && overlay.playing()) || ovPlayer.playing()) {
                if (!ovStopAt) ovStopAt = now + 800;              // let the fade-out play
                else if (now >= ovStopAt) { ovStopAt = 0; if (overlay) overlay.stop(); ovPlayer.stop(); }
            }
            if (wantsHu() && on && !d.demo && !probe.busy) {
                huStopAt = 0;
                if (!player.playing() && now >= huRetryAt) { huRetryAt = now + 15000; player.start(); }
            } else if (player.playing()) {
                if (!huStopAt) huStopAt = now + 800;              // let the fade-out play
                else if (now >= huStopAt) { huStopAt = 0; player.stop(); }
            }
            const ph = server.phoneConnected();
            if (ph !== lastPhone) { lastPhone = ph; dirty = true; say(ph ? 'Phone connected' : 'Phone disconnected'); }
        }, 50);
        setInterval(() => server.poll(), 1000);

        function rows() {
            const d = car.data(), r = [];
            const real = target.running
                ? Math.round(d.rpm) + ' rpm  -  ' + (typeof d.speed === 'number' ? Math.round(d.speed) : '--') + ' km/h  -  ' +
                  (target.loadSource === 'torque' ? Math.round(d.torque) + ' Nm' : target.loadSource === 'accel' ? 'load from accel.' : 'no torque signal')
                : target.reason;
            r.push({ name: target.demo ? 'Car (DEMO data)' : 'Car', value: real, state: target.running ? (target.demo ? 'warn' : 'ok') : 'off' });
            r.push({ name: 'Sound', value: !cfg.on ? 'Off' : sounding() ? 'On - following the engine' : target.demo ? 'On - silent with demo data' : 'On - waiting for the engine',
                state: !cfg.on ? 'off' : sounding() ? 'ok' : 'warn' });
            const ph = server.phoneConnected();
            if (output() === 'overlay' && ovPcm()) {
                r.push({ name: 'Head unit overlay', value: ovPlayer.playing()
                    ? (ovPlayer.status === 'playing' ? 'Live through the PCM tool - follows the engine' : 'Connecting the overlay channel')
                    : ovPlayer.detail || (sounding() ? 'Starting' : 'Waiting for sound on and engine'),
                    state: ovPlayer.status === 'error' ? 'bad' : ovPlayer.status === 'playing' ? 'ok' : 'warn' });
            } else if (output() === 'overlay') {
                const st = overlay.stats, secs = (st.served / 48000).toFixed(0);
                r.push({ name: 'Head unit overlay', value: overlay.playing()
                    ? (overlay.detail || 'Running') + ' - player read ' + secs + ' s' + (st.playerTime !== null ? ', player time ' + (st.playerTime / 1000).toFixed(0) + ' s' : '')
                    : overlay.detail || (sounding() ? 'Starting' : 'Waiting for sound on and engine'),
                    state: overlay.status === 'error' ? 'bad' : overlay.playing() && st.served > 0 ? 'ok' : 'warn' });
            }
            r.push({ name: 'Phone', value: output() !== 'phone' && output() !== 'both' ? 'Not used (output: ' + OUT_NAME[output()] + ')' : ph ? 'Connected - sound plays on the phone' : 'Not linked - see PHONE',
                state: output() === 'car' ? 'off' : ph ? 'ok' : 'warn' });
            r.push({ name: 'Head unit audio', value: !huBackend ? 'Install tool Active Sound PCM Output' : !wantsHu() ? 'Not used (output: ' + OUT_NAME[output()] + ')' :
                player.playing() ? 'Playing via ' + huBackend.name + ' (speakers not confirmed)' : player.detail || 'Ready (' + huBackend.name + ')',
                state: !wantsHu() ? 'off' : player.status === 'error' ? 'bad' : player.playing() ? 'ok' : 'warn' });
            return r;
        }
        function viewModel() {
            if (notice && Date.now() - noticeAt > 4000) notice = null;
            return {
                page, profile: profile(), on: cfg.on, volume: cfg.volume, output: output(), tune: tuneOf(),
                cfg: Object.assign({}, cfg, realCfg(), { redlineHeld: ctx.settings.held('redline'), torqueHeld: ctx.settings.held('maxTorque'),
                    redlineAuto: ctx.settings.get('redline') === 0, torqueAuto: !(ctx.settings.get('maxTorque') > 0) }),
                rpm: target.rpm, load: target.load, running: target.running, demo: target.demo,
                audible: sounding(), rows: rows(), notice,
                huAvailable: !!huBackend, huBackend: huBackend ? huBackend.name : '', ovPcm: ovPcm(),
                exporting, exportText, huTest, probe: probeView,
                probeNote: ctx.signals ? '' : 'No car signals in this runtime: the probe needs the head unit',
                phone: { link: server.url(), listening: server.listening, error: server.error, net: server.net,
                    port: server.port, connected: server.phoneConnected() },
            };
        }

        const open = (i) => { page = i; notice = null; dirty = true; };
        if (typeof ctx.onTab === 'function') ctx.onTab((i) => { if (i >= 0 && i < 6) open(i); });
        ctx.ui.onClick('BTN_TOGGLE', a.toggle);
        ctx.ui.onClick('BTN_NEXT', a.next);
        ctx.ui.onClick('BTN_PREV', a.prev);
        ctx.ui.onClick('BTN_VOLUP', a.volUp);
        ctx.ui.onClick('BTN_VOLDN', a.volDown);
        ctx.ui.onClick('BTN_PAGE', () => open((page + 1) % 6));
        ctx.ui.onClick('BTN_EXPORT', a.exportWav);
        ctx.ui.onClick('BTN_TUNE_RESET', a.tuneReset);
        ctx.ui.onClick('BTN_HU_TEST', a.huTest);
        // the page draws all of these itself: keep them out of BMW's button bar where the kit runs the
        // screen (otherwise the bar covers the page's bottom row); they stay for the other render paths
        if (typeof ctx.hideButton === 'function') {
            // (myapp-id7 0.5.2: Settings too - the kit then shows it as the header's last tab; 0.5.x had no Settings at all)
            ['BTN_TOGGLE', 'BTN_NEXT', 'BTN_PREV', 'BTN_VOLUP', 'BTN_VOLDN', 'BTN_PAGE', 'BTN_EXPORT', 'BTN_TUNE_RESET', 'BTN_HU_TEST', 'BTN_SETTINGS'].forEach((id) => ctx.hideButton(id));
        }

        let lastDraw = 0;
        ctx.loop('MAIN', 15, () => {
            const now = Date.now();
            const animate = page === PAGE.SOUND && target.running;
            if (!animate && !dirty && now - lastDraw < 1000) return undefined;
            dirty = false; lastDraw = now;
            return ctx.ui.image('MAIN_GFX', ui.draw(ctx.canvas(W, H), ctx.theme(), viewModel(), a));
        });
        log.info('Active Sound started: ' + cfg.profile + ', sound ' + (cfg.on ? 'on' : 'off') + ', output ' + cfg.output);
    },
});
