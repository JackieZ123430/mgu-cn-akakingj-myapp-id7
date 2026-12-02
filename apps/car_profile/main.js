'use strict';
/**
 * Car profile - one place for the car's engine values and units, followed by the other apps.
 *
 * Settings: the engine (Auto / Diesel / Petrol / Plug-in hybrid), the shift lights (yellow at, red at, the shift now
 * warning), where the rev gauges end, the engine's top rpm (the redline, its limiter), cold rev limit, when oil and
 * coolant count as warm, when oil, coolant and gearbox count as too hot (red), and the speed (the distances with it),
 * temperature, pressure, fuel use, torque and power units. Each one starts at "Each app": until it is set here, every
 * app keeps its own setting - but the engine, which starts on Auto (from the car, 1.12.0): the kind of car found
 * (detect.js: a plug-in hybrid, an M car, a diesel or a petrol car) is written for the apps.
 * What is set is written for the other apps (profile.js: /dev/shm/car-profile.json). Their kit follows it for the
 * settings that name it (app.json "profile") and shows those settings with the profile's value, not changeable there.
 * Uninstalled (or everything back on "Each app"), every app has its own settings again: from the next start of the
 * head unit, or at once with "Each app".
 * It runs from the platform's start (app.json "autostart"): the profile is there for the other apps without opening it.
 * Page, two tabs: Car (the engine, warm-up and too hot, the units) and Display and clock (the skin, colour theme,
 * screen layout, renderer and demo data; the AK clusters' clock, fuel tank and electric range, which comes up at every
 * start; where the G-force circle, the speedometers and the boost gauges end): the groups with each
 * value and the apps that follow it (what a value does in its values' list: app.json "help"); in the header, whether
 * anything is set for them.
 * Each row is a place for the iDrive controller and a tap: pressed, its values' list (kit/sheet.js) over the page.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const P = require('./profile');
const { listSheet } = require('./kit/sheet');
const Detect = require('./detect');
const { t: translate } = require('./kit/i18n');

const W = 1600, H = 520;

async function background(bg) {
    const { settings, log, spec } = bg;
    const state = { at: 0, error: '', car: null };
    // Engine: Auto (from the car): which car this is (detect.js), written for the apps in its place
    const car = Detect.create({ dataDir: bg.dataDir, log, onChange: () => { write(); phevMark(); } });
    state.car = car;
    // (1.15.9: a plug-in hybrid's own settings - its electric range when full - offered only for one: the engine set to
    // Plug-in hybrid, or on Auto with a plug-in hybrid found. Hidden "phevShown", the rows' "when")
    function phevMark() {
        const e = settings.get('engine'), v = e === 'phev' || (e === 'auto' && !!state.car && state.car.kind() === 'phev');
        if (settings.get('phevShown') !== v) settings.set('phevShown', v);
    }
    phevMark();
    const write = () => {
        try { P.publish(settings, spec.version, log, car.kind(), car.sport()); state.at = Date.now(); state.error = ''; } catch (e) { state.error = String(e && e.message || e); log.warn('car profile: ' + state.error); }
    };
    // (1.12.0: the engine starts on Auto. One left on Each app as it came, before Auto was the default, goes to Auto once)
    if (!settings.get('engineAuto')) {
        if (settings.get('engine') === 'app') { settings.set('engine', 'auto'); log.info('Engine: Auto (from the car), the new default'); }
        settings.set('engineAuto', true);
    }
    // (1.13.0: the rev gauges' end, the redline and the speedometer start on Auto too - the car's own cluster's for the
    // kind of car. Those left on Each app as they came go to Auto once)
    if (!settings.get('gaugesAuto')) {
        const was = [];
        [['rpmScale', -1, 0], ['redline', -1, 0], ['speedMax', 'app', 'auto']].forEach(([k, each, auto]) => {
            if (settings.get(k) === each) { settings.set(k, auto); was.push(k); }
        });
        if (was.length) log.info('Auto (from the car), the new default: ' + was.join(', '));
        settings.set('gaugesAuto', true);
    }
    // (1.14.0: the yellow, the red and the shift warning start on Auto as well - the car's own cluster's, the shift
    // warning where its red turns solid. Those left on Each app go to Auto once)
    if (!settings.get('lightsAuto')) {
        const was = ['lightStart', 'lightRed', 'shiftAt'].filter((k) => settings.get(k) === -1);
        was.forEach((k) => settings.set(k, 0));
        if (was.length) log.info('Auto (from the car), the new default: ' + was.join(', '));
        settings.set('lightsAuto', true);
    }
    if (bg.signals && bg.signals.watch) {
        car.handlers().forEach(([iface, handlers]) => {
            bg.signals.watch(iface, '1', handlers, log, { pollMs: 5000 })
                .then((r) => { if (r && r.error) log.warn('car: ' + iface + ': ' + r.error); })
                .catch((e) => log.warn('car: ' + iface + ': ' + e));
        });
    }
    // (Electric range when full is in km, shown in miles with mph: one set in miles before 1.9.0 moves once, to the
    // nearest of its values; the apps that read it in miles follow their own again)
    const v = settings.values || {};
    if (typeof v.eFull === 'number') {
        const mi = v.eFull, km = mi * 1.609344, steps = ((settings.item && settings.item('eFullKm')) || {}).steps || [];
        const to = mi > 0 ? steps.filter((x) => x > 0).reduce((a, b) => (a === null || Math.abs(b - km) < Math.abs(a - km) ? b : a), null) : null;
        delete v.eFull;                         // (saved without it with eFullKm: once)
        settings.set('eFullKm', to !== null ? to : settings.get('eFullKm'));
        if (to !== null) log.info('Electric range when full: ' + mi + ' mi is ' + to + ' km now');
    }
    write();
    settings.onChange((key) => { if (key !== 'phevShown') phevMark(); if (P.KEYS.indexOf(key) >= 0) write(); });
    // written again should it be gone (another start of the head unit's tmpfs, a hand cleaning /dev/shm)
    const timer = setInterval(write, 30000);
    if (timer.unref) timer.unref();
    return { state, write };
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings } = ctx;
        const { state } = ctx.background || await background(ctx);
        // Engine on Auto: the kind of car found, by it ("Auto (from the car)  ·  Plug-in hybrid (petrol)")
        const display = settings.display.bind(settings);
        // (and the gauges on Auto: what they are for that kind of car, "Auto  ·  7000 rpm")
        // (1.15.4: with a figure after it, an Auto's own words in brackets left to its values' list - "Auto  ·  260 km/h
        // (160 mph)", not "Auto (from the car)  ·  ...": in Korean the two ran into the row's name)
        const plain = (d) => String(d).replace(/\s*\([^)]*\)\s*$/, '');
        settings.display = (key) => {
            const d0 = display(key), found = state.car ? state.car.kind() : null;
            const with_ = (fig) => plain(d0) + '  \u00b7  ' + fig;
            const opt = (k, v) => (((settings.item && settings.item(k)) || {}).options || []).find((x) => x[0] === v);
            if (key === 'engine') {
                const o = settings.get('engine') === 'auto' && found ? opt('engine', found) : null;
                return o ? with_(o[1]) : d0;
            }
            // (the power and torque gauges on Auto: the Sport Display's most, once the car has sent it)
            if ((key === 'powerMax' || key === 'torqueMax') && settings.get(key) === 0) {
                const sp = state.car ? state.car.sport() : {}, n = key === 'powerMax' ? sp.kw : sp.nm, it = settings.item && settings.item(key);
                return n && it && settings.numberText ? with_(settings.numberText(Object.assign({}, it, { labels: null }), n)) : d0;
            }
            const g = P.gaugesOf(P.kindOf(settings, found)), v = settings.get(key);
            const auto0 = ['rpmScale', 'redline', 'lightRed', 'shiftAt', 'lightStart'].indexOf(key) >= 0 && v === 0;
            if (!g || !auto0 && !(key === 'speedMax' && v === 'auto')) return d0;
            const s = settings.item && settings.item(key);
            // (the yellow on Auto has a figure for an M car only: the others' rows say Auto as it is)
            if (key !== 'speedMax' && !g[key]) return d0;
            const shown = key === 'speedMax' ? (opt('speedMax', g.speedMax) || [])[1] : s && settings.numberText ? settings.numberText(s, g[key]) : String(g[key]);
            return shown ? with_(shown) : d0;
        };
        const items = (ctx.spec.settings || []).filter((s) => P.KEYS.indexOf(s.key) >= 0);
        // (a value kept in one unit and shown in another's, "unitBy": with that unit on Each app, in every unit the
        // apps may show it in - "50 km / 31 mi" - on the rows and in the values' lists alike)
        const numberText = settings.numberText && settings.numberText.bind(settings);
        // (the power and torque gauges' ends, kept in kW and Nm: shown in hp and kgm - the owner's - or in the power and
        // torque units set here; kgm to a tenth: 420 Nm is 42.8 kgm)
        const SHOWN = { powerMax: { app: ['hp', 1.34102, 0], hp: ['hp', 1.34102, 0], ps: ['PS', 1.35962, 0], kw: ['kW', 1, 0] },
            torqueMax: { app: ['kgm', 0.101972, 1], kgm: ['kgm', 0.101972, 1], nm: ['Nm', 1, 0], lbft: ['lb-ft', 0.737562, 0] } };
        const shownIn = (s, v) => {
            const u = SHOWN[s.key][settings.get(s.unitBy)] || SHOWN[s.key].app;
            // (a whole figure without its ".0": the lists' 40 kgm, not 40.0)
            return (v * u[1]).toFixed(u[2]).replace(/\.0$/, '') + ' ' + u[0];
        };
        /*
         * 1.15.7: the gauges' values in the units set here (the owner: "the PS and hp - and torque, psi - as the unit
         * rows say"). Power and torque set by hand in round figures of the unit shown, the next one up from the
         * car's: power every 50 (hp, PS or kW: a 184 hp car's 200 hp), torque every 10 kgm (100 Nm, 50 lb-ft: a 30.6
         * kgm car's 40). Kept in kW and Nm as before, so a figure set in one unit reads as it is in another. The
         * boost gauge's and the speedometer's ends in the pressure and speed units set here (both while each app's).
         */
        const STEPS = {
            powerMax: { hp: [100, 700, 50], ps: [100, 700, 50], kw: [50, 500, 50] },
            torqueMax: { kgm: [20, 100, 10], nm: [200, 1000, 100], lbft: [150, 750, 50] },
        };
        // (the car's own boost gauges: 15, 20 and 30 psi end at 2.0 bar / 200 kPa in bar and kPa, 45 psi at 3.0 / 300 - so in
        // those two only the 2.0 and the 3.0 are offered)
        const BOOST = { 15: ['15 psi', '2.0 bar', '200 kPa'], 20: ['20 psi', '2.0 bar', '200 kPa'], 30: ['30 psi', '2.0 bar', '200 kPa'], 45: ['45 psi', '3.0 bar', '300 kPa'] };
        const own = (k) => settings.item && settings.item(k);
        const boostLabels0 = own('boostMax') && Object.assign({}, own('boostMax').labels), boostSteps0 = own('boostMax') && own('boostMax').steps.slice();
        const speedOptions0 = own('speedMax') && own('speedMax').options.map((o) => o.slice());
        function unitsShown() {
            ['powerMax', 'torqueMax'].forEach((k) => {
                const s = own(k);
                if (!s) return;
                const unit = settings.get(s.unitBy), uk = STEPS[k][unit] ? unit : k === 'powerMax' ? 'hp' : 'kgm', st = STEPS[k][uk];
                const per = SHOWN[k][uk][1], list = [0];
                for (let f = st[0]; f <= st[1] + 1e-9; f += st[2]) list.push(Math.round(f / per * 10000) / 10000);
                s.steps = list;
            });
            const b = own('boostMax'), pu = settings.get('pressUnit');
            if (b && boostLabels0) {
                const i = { psi: 0, bar: 1, kpa: 2 }[pu];
                b.labels = Object.assign({}, boostLabels0);
                if (i !== undefined) Object.keys(BOOST).forEach((v) => { b.labels[v] = BOOST[v][i]; });
                b.steps = i === 1 || i === 2 ? [0, 30, 45] : boostSteps0.slice();
            }
            const sp = own('speedMax'), su = settings.get('speedUnit');
            if (sp && speedOptions0) {
                sp.options = speedOptions0.map((o) => {
                    const m = /^(\d+) km\/h \((\d+) mph\)$/.exec(o[1]);
                    return m && su === 'kmh' ? [o[0], m[1] + ' km/h'] : m && su === 'mph' ? [o[0], m[2] + ' mph'] : o;
                });
            }
        }
        unitsShown();
        if (numberText) {
            settings.numberText = (s, v) => (SHOWN[s.key] && typeof v === 'number' && !(s.labels && s.labels[String(v)] !== undefined) ? shownIn(s, v)
                : s.unitBy && s.units && typeof v === 'number' && !(s.labels && s.labels[String(v)] !== undefined)
                && !P.isSet(settings.get(s.unitBy))
                ? [numberText(s, v)].concat(Object.keys(s.units).map((k) => Math.round(v * (s.units[k].mul || 1) + (s.units[k].add || 0)) + ' ' + s.units[k].unit)).join(' / ')
                : numberText(s, v));
        }

        /**
         * A row pressed (the iDrive controller or a tap): its values' list over the page, the one set marked; a
         * value chosen, or Back, and the page is back. Where the kit can't draw it (another renderer): the HMI's
         * settings.
         */
        function edit(s) {
            const sh = listSheet(settings, null, { version: ctx.spec.version });
            const own = settings.schema.find((x) => x.key === s.key) || s;
            const vals = own.type === 'choice' ? (own.options || []).map((o) => o[0]) : own.steps || [];
            sh.settings = true;
            sh.group = own.group || null;
            sh.focus = Math.max(0, settings.schema.filter((x) => (x.group || null) === sh.group && (!settings.shown || settings.shown(x))).findIndex((x) => x.key === own.key));
            sh.open = own;
            sh.sub = Math.max(0, vals.indexOf(settings.get(own.key)));
            sh.controller = true;
            let direct = true;      // opened from the page: done with this one value
            const choose = sh.choose, back = sh.back;
            sh.choose = function () { const was = direct && !!this.open; const r = choose.call(this); return was ? 'close' : r; };
            sh.back = function () { if (direct && this.open && !this.child) return 'close'; direct = false; return back.call(this); };
            sh.onClose = () => render();
            if (ctx.sheet && ctx.sheet(sh)) return null;
            return ui.open('SETTINGS');
        }

        function row(cv, t, x, y, w, s, pitch) {
            const v = settings.get(s.key), on = P.isSet(v);
            // the whole row: the controller's place (in order down the columns) and a tap
            cv.target(x - 12, y - 2, w + 24, Math.min(50, pitch - 4), () => edit(s), 'row_' + s.key, 8);
            // (the name smaller where it would reach the value, 15 at the least; 1.15.4: the value smaller too where even
            // then the two would meet - down to 16, cut with ".." past that - so they never run into each other, as
            // "자동 (차량 스포츠 디스플레이)  ·  355 hp" over "출력 게이지 최고값" did)
            const VB = { font: 'bold' };
            let val = settings.display(s.key), vs = 23;
            const most = w - 16 - Math.min(cv.textWidth(s.label, 15), w * 0.45);
            while (vs > 16 && cv.textWidth(val, vs, VB) > most) vs--;
            if (cv.textWidth(val, vs, VB) > most) {
                const full = translate(val);
                let n = full.length;
                while (n > 1 && cv.textWidth(full.slice(0, n) + '..', vs, Object.assign({ literal: true }, VB)) > most) n--;
                val = { s: full.slice(0, n).replace(/\s+$/, '') + '..', literal: true };
            }
            const vo = Object.assign({ align: 'right', literal: !!val.literal }, VB), vt = val.literal ? val.s : val;
            const vw = cv.textWidth(vt, vs, vo), room = w - vw - 16;
            const lw = cv.textWidth(s.label, 21);
            const ls = lw <= room ? 21 : Math.max(15, Math.floor(21 * room / Math.max(1, lw)));
            cv.text(s.label, x, y + 20, ls, t.text);
            cv.text(vt, x + w, y + 20, vs, on ? (t.sel || t.accent) : t.dim, vo);
            const who = (P.FOLLOW[s.key] || []).join(', ');
            // (the apps that follow it: smaller where the list would run past the panel, 11 at least; what the value
            // does: its "help", in its values' list)
            if (who) cv.text(who, x, y + 42, Math.max(11, Math.min(15, Math.floor(15 * w / Math.max(1, cv.textWidth(who, 15))))), on ? t.dim : withAlpha(t.dim, 0.55));
            cv.fillRect(x, y + 51, w, 1, withAlpha(t.tick || t.dim, 0.25));
        }

        let page = 0;
        // (1.16.0: the AK apps' signs, the traffic light and the distances their own tab)
        const TABS = ['Car', 'Display and clock', 'Signs'];
        function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            const gap = 16, pw = Math.floor((W - gap * 4) / 3), top = G.TOP + 4, bottom = G.pageBottom(cv) - 8;
            // (a row offered only with another value, "when": the colour theme with the classic skin)
            const group = (g) => items.filter((s) => s.group === g && (!settings.shown || settings.shown(s)));
            const column = (i, all) => {
                // (a panel with no row offered left out: the battery's on a car that is no plug-in hybrid)
                const panels = all.filter(([g]) => [].concat(g).some((x) => group(x).length));
                // each panel's rows 56 apart, 52 where two share a column; the last panel down to the page's bottom
                // (a lone panel of more than 7 rows: closer, so they fit down to the page's bottom)
                const x = gap + i * (pw + gap);
                let y = top;
                panels.forEach(([g, title], k) => {
                    // (a panel of more than one group: their rows one after the other)
                    const rows = [].concat.apply([], [].concat(g).map(group)), last = k === panels.length - 1;
                    const pitch = panels.length > 1 ? 52 : Math.min(56, Math.floor((bottom - top - 62) / Math.max(1, rows.length)));
                    const p = G.panel(cv, t, x, y, pw, last ? bottom - y : 64 + rows.length * pitch, title);
                    rows.forEach((s, j) => row(cv, t, p.x + 22, p.y + 58 + j * pitch, p.w - 44, s, pitch));
                    y = p.y + p.h + gap;
                });
            };
            if (page === 0) {
                column(0, [['Engine', 'Engine']]);
                // warm-up and too hot in one panel: seven rows as the other columns (with the gearbox oil's warm-up, two panels
                // of four and three no longer fit the page)
                column(1, [[['Warm-up', 'Too hot'], 'Warm-up and too hot']]);
                column(2, [['Units', 'Units']]);
            } else if (page === 2) {
                // (1.16.0) the speed limit sign, no stopping, the speed camera and the traffic light; how far each is
                column(0, [['Signs', 'Signs and traffic light']]);
                column(1, [['Distances', 'Distances']]);
            } else {
                // the screens' look (every app), then the AK clusters' clock and a plug-in hybrid's battery (1.15.0: the
                // fuel's two rows gone)
                column(0, [['Display', 'Display']]);
                // (the clock's two rows; under them the gauges' ends: the G-force circle, the speedometer, boost)
                column(1, [['Clock', 'Clock'], [['G-force', 'Gauges'], 'Gauges']]);
                // (1.17.6, the owner's: Start on the cluster gone - the AK clusters keep the cluster for the one on it when
                // the car was last switched off, Layouts 0.87.1 / ID8 0.34.0; Show on the cluster stays as it was left)
                column(2, [['Battery', 'Battery']]);
            }
            // whether the other apps have it, in the header (each text translated whole)
            const n = Object.keys(P.valuesOf(settings, state.car && state.car.kind(), state.car && state.car.sport())).length;
            const badge = state.error ? { text: 'Not written for the apps', color: 'crit' }
                : n ? { text: 'Set for the apps', color: t.sel || t.accent } : { text: 'Nothing set: each app as it is', color: t.dim };
            G.frame(cv, t, TABS, page, [badge]);
            return ui.image('MAIN_GFX', cv);
        }

        if (ctx.onTab) ctx.onTab((i) => { page = i === 1 || i === 2 ? i : 0; return render(); });
        settings.onChange(() => { unitsShown(); return render(); });
        ctx.loop('MAIN', 2, render);
        render().then(() => ctx.log.info('first frame done')).catch((e) => ctx.log.warn('first render: ' + e));
    },
});
