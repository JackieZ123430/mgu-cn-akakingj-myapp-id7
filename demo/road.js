'use strict';
/**
 * demo/road.js - the road's signs and the public lists' places, as the MGU demo makes them (1.17.0), for what the
 * cluster apps were given in Nov 2026: the warning signs the front camera reads (where each stands), the speed
 * cameras, the speed bumps and the traffic lights of the public lists (AK HUD Info reads them with the car's position).
 *
 *   signs   signEvent(type, side, x): the front camera's TrafficSignRecognitionFrontCamera event as the owner's drives
 *           of Nov 28 2026 had it - one event as the car passes a sign: { trafficSignRecognition: { numberSigns,
 *           trafficSign: [{ type, value, location: { x m ahead, y m to the LEFT, z, locationInvalidFlags: 0 },
 *           position: { left, right, overhead } }] } }. Side 'side' is a side road's sign (more than 12 m aside: the
 *           apps leave it out). auto: one of AUTO_SIGNS every AUTO_MS.
 *   drive   makeDrive(infoDir): the car driven past one place of a public list - a fixed speed camera, a section's start
 *           camera, a child zone's camera, a speed bump, a traffic light: the list's own place (AK HUD Info's data
 *           modules and decoders), the nearest of its kind to the demo's street (세종대로, 서울시청 앞: a public place,
 *           not anyone's), on a straight line through it whose way is clear of the list's other places. The position
 *           goes to the apps as the car's Positioning currentLocation (degrees, once a second), moved on with the
 *           car's speed: 600 m before the place to 150 m past it (a section: its length and 300 m more), a pause, again.
 *           (1.19.1) A section's whole way is clear: no other section's start on it (AK HUD Info would start that one),
 *           nor an end camera before its own length.
 *
 * THE COORDINATES ARE NEVER WRITTEN: they live in this process's memory and go to the apps' processes only (IPC); not
 * to car.json, a log or the page (the page gets the kind, the distance, the limit). The lists are loaded only to pick
 * the place and let go after.
 *
 *   state (car.json's extra.road): { side, x, auto, drive }   side: right | overhead | left | side   x: 30 | 60 | 100
 *     drive: off | cam | section | child | bump | light
 */
const path = require('path');

const SIGNS = [
    ['DS_ONE_BUMP', '과속방지턱'], ['DS_PEDESTRIAN_CROSSING', '횡단보도'], ['DS_CHILDREN', '어린이 보호'], ['DS_CROSS_ROAD', '교차로'],
    ['DS_BEND_LEFT', '좌로 굽은 도로'], ['DS_BEND_RIGHT', '우로 굽은 도로'], ['DS_DOUBLE_BEND_LEFT_FIRST', '좌우로 이중 굽은 도로'],
    ['DS_ROAD_FROM_LEFT__DEGREE', '좌합류'], ['DS_ROAD_FROM_RIGHT__DEGREE', '우합류'], ['DS_ROAD_NARROW_BOTH_SIDES', '도로 폭 좁아짐'],
    ['DS_ROAD_WORKS', '공사 중'], ['DS_TRAFFIC_LIGHT', '신호기'], ['DS_SPLIPPERY_ROAD', '미끄러운 도로'], ['DS_ANIMAL_CROSSING', '야생동물'],
    ['DS_RIGHT_DOWNWARDS', '내리막'], ['DS_RIGHT_UPWARDS', '오르막'], ['DS_TRAIN_CROSS', '철길 건널목'], ['DS_TWO_WAY_TRAFFIC', '양측방 통행'],
    ['DS_BYCICLE_CROSSING', '자전거'], ['DS_RIVER_BANK', '강변도로'], ['DS_CROSS_ROAD_SMALL_ROAD', '우선도로'], ['DS_LOW_FLYING_AIRCRAFT', '비행기'],
    ['STOP_SIGN', '일시정지'], ['GIVE_WAY', '양보'], ['NO_ENTRY', '진입금지'], ['VEHICLES_PROHIBITED', '자동차 통행금지'], ['ALL_VEHICLES_PROHIBITED', '통행금지'],
    ['ROUNDABOUT_SIGN', '회전교차로'], ['NO_STANDING_ANYTIME', '주정차 금지'], ['NO_PASSING_SIGN', '앞지르기 금지'], ['WITHDRAWAL_NO_PASSING_SIGN', '앞지르기 금지 해제'],
];
const TYPES = SIGNS.map((s) => s[0]);
// where a sign stands: y m to the left (the owner's drives: the car's own road's -7.6 ... +2.2, the central reserve's +9.3, a side road's -28)
const SIDES = { right: { y: -5.5, pos: 'right' }, overhead: { y: -1.5, pos: 'overhead' }, left: { y: 6.5, pos: 'left' }, side: { y: -24, pos: 'right' } };
const XS = [30, 60, 100];
const DRIVES = ['off', 'cam', 'section', 'child', 'bump', 'light'];
const ROUTES = ['off', 'fixed', 'mobile', 'section'];
const DEFAULT = () => ({ side: 'right', x: 60, auto: false, drive: 'off', route: 'off' });
function clean(s) {
    const d = DEFAULT(), o = s && typeof s === 'object' ? s : {};
    return { side: SIDES[o.side] ? o.side : d.side, x: XS.indexOf(o.x) >= 0 ? o.x : d.x, auto: o.auto === true, drive: DRIVES.indexOf(o.drive) >= 0 ? o.drive : d.drive,
        route: ROUTES.indexOf(o.route) >= 0 ? o.route : d.route };
}
/** One sign as the event carries it. */
function signOf(type, side, x) {
    const S = SIDES[side] || SIDES.right;
    return { type, value: 0,
        location: { x: typeof x === 'number' ? x : 60, y: S.y, z: S.pos === 'overhead' ? 5.2 : 2.1, locationInvalidFlags: 0 },
        position: { left: S.pos === 'left', right: S.pos === 'right', overhead: S.pos === 'overhead' },
        firstSupplementalType: 'NO_SUPPLEMENTAL_SIGN' };
}
/** One sign passed: the camera's event. */
function signEvent(type, side, x) { return signsEvent([{ type, side, x }]); }
/* (1.17.1, the owner: several at once - "as far as each app allows") one event with several signs, as the car sends two
   standing together (one pole): MAX_TOGETHER at most, a type once; each app shows as many as it does (AK Cluster
   Layouts and ID8 two, AK HUD Info three), the first ones */
const MAX_TOGETHER = 3;
function signsEvent(list) {
    const seen = {}, l = (list || []).filter((s) => s && TYPES.indexOf(s.type) >= 0 && !seen[s.type] && (seen[s.type] = true)).slice(0, MAX_TOGETHER);
    return { trafficSignRecognition: { numberSigns: l.length, trafficSign: l.map((s) => signOf(s.type, s.side, s.x)) } };
}
/* the demo's own round: the warnings, a give way and a stop, a side road's no entry (left out), a no stopping (shown
   only while the car stands: Layouts' Settings > No stopping signs, ID8's own) */
const AUTO_MS = 8000;
const AUTO_SIGNS = [['DS_ONE_BUMP', 'right'], ['DS_PEDESTRIAN_CROSSING', 'overhead'], ['DS_CHILDREN', 'right'], ['NO_ENTRY', 'side'],
    [['DS_CHILDREN', 'DS_PEDESTRIAN_CROSSING'], 'right'],    // (1.17.1: two on one pole, one event)
    ['DS_BEND_RIGHT', 'right'], ['DS_ROAD_WORKS', 'left'], ['GIVE_WAY', 'right'], ['NO_STANDING_ANYTIME', 'right'], ['DS_CROSS_ROAD', 'overhead'], ['STOP_SIGN', 'right']];

/* ---------------- the public lists' drive ---------------- */
const HOME = { lat: 37.5663, lon: 126.9779 };        // 세종대로, 서울시청 앞 (a public place)
const BEFORE_M = 600, AFTER_M = 150, PAUSE_MS = 6000, FIX_MS = 1000, CORRIDOR_M = 30, NEAR_KM = 30;
const LAT_M = 110540, rad = Math.PI / 180;
const NAMES = { cam: '고정식 과속카메라', section: '구간 단속 시작', child: '어린이 보호구역 카메라', bump: '과속방지턱', light: '신호등' };
const ROUND = (m) => Math.round(m / 10) * 10;
const local = (o, lat, lon) => [(lon - o.lon) * Math.cos(o.lat * rad) * 111320, (lat - o.lat) * LAT_M];

function makeDrive(infoDir, log) {
    let kind = 'off', target = null, s = 0, total = 0, pauseUntil = 0, lastFix = 0, why = null, bumpSaid = false;
    /** A list as { n, lat[], lon[], limit?, flags?, len? }, by AK HUD Info's own decoders. */
    function table(k) {
        if (!infoDir) throw new Error('AK HUD Info이 없습니다 (myapp-cluster)');
        if (k === 'bump' || k === 'light') {
            const TL = require(path.join(infoDir, 'traffic_lights.js'));
            const f = path.join(infoDir, k === 'bump' ? 'speed_bumps_data.js' : 'traffic_lights_data.js');
            try { return TL.decode(require(f)); } finally { try { delete require.cache[require.resolve(f)]; } catch (e) { /* not loaded */ } }
        }
        const SC = require(path.join(infoDir, 'speed_cams.js'));
        try { return { F: SC.F, t: SC.load() }; } finally { try { SC.unload(); } catch (e) { /* not loaded */ } }
    }
    /** The place to drive past: the nearest of the kind with a clear way to it; null with none. */
    function pick(k) {
        const raw = table(k), t = raw.t || raw, F = raw.F || {};
        const ok = (i) => k === 'cam' ? !(t.flags[i] & (F.START | F.END | F.CHILD | F.ELDER)) && t.limit[i] > 0
            : k === 'section' ? !!(t.flags[i] & F.START) && t.len[i] > 0 : k === 'child' ? !!(t.flags[i] & F.CHILD) : true;
        const near = [];
        for (let i = 0; i < t.n; i++) {
            if (!ok(i)) continue;
            const [x, y] = local(HOME, t.lat[i], t.lon[i]), d = Math.hypot(x, y);
            if (d < NEAR_KM * 1000) near.push([d, i]);
        }
        near.sort((a, b) => a[0] - b[0]);
        for (const [, i] of near.slice(0, 40)) {
            const o = { lat: t.lat[i], lon: t.lon[i] };
            // (1.19.1) a section's drive runs its length and 300 m more past the start: the way checked that far
            const len = k === 'section' ? t.len[i] : 0, after = len ? len + 300 : AFTER_M;
            const reach = Math.max(BEFORE_M, after) + 100;
            const dLat = reach / LAT_M, dLon = reach / (111320 * Math.cos(o.lat * rad));
            // (the list's places near it, for a way that passes none of them before it)
            const others = [];
            for (let j = 0; j < t.n; j++) {
                if (j === i || Math.abs(t.lat[j] - o.lat) > dLat || Math.abs(t.lon[j] - o.lon) > dLon) continue;
                const [x, y] = local(o, t.lat[j], t.lon[j]);
                others.push([x, y, t.flags ? t.flags[j] : 0]);
            }
            for (let h = 0; h < 360; h += 15) {
                const ux = Math.sin(h * rad), uy = Math.cos(h * rad);
                const clear = others.every(([x, y, f]) => {
                    const a = x * ux + y * uy, side = Math.abs(x * uy - y * ux);
                    if (side >= CORRIDOR_M) return true;
                    if (a > -BEFORE_M - 50 && a < AFTER_M) return false;
                    // (1.19.1) past it, in a section: no other start (Info would start that one), no end before its own
                    if (len && a >= AFTER_M && a < after) {
                        if (f & F.START) return false;
                        if (f & F.END && a < len - 200) return false;
                    }
                    return true;
                });
                if (clear) return { lat: o.lat, lon: o.lon, heading: h, limit: t.limit ? t.limit[i] : null, len, child: k === 'child' };
            }
        }
        return null;
    }
    function set(k) {
        why = null; target = null; kind = 'off'; bumpSaid = false;
        if (k === 'off' || DRIVES.indexOf(k) < 0) return null;
        try { target = pick(k); } catch (e) { why = String(e && e.message || e); }
        if (!target) { why = why || '목록에서 고를 곳이 없습니다'; return why; }
        kind = k; s = 0; pauseUntil = 0; lastFix = 0;
        total = BEFORE_M + (target.len ? target.len + 300 : AFTER_M);
        if (log) log('demo: public list drive: ' + NAMES[k] + (target.limit ? ' (limit ' + target.limit + ')' : ''));
        return null;
    }
    const at = (m) => {
        const ux = Math.sin(target.heading * rad), uy = Math.cos(target.heading * rad), d = m - BEFORE_M;
        return { lat: target.lat + d * uy / LAT_M, lon: target.lon + d * ux / (111320 * Math.cos(target.lat * rad)) };
    };
    /** The drive moved on (dt s, the car's km/h): a fix when one is due ({ lat, lon, heading }), else null. */
    function step(dt, kmh, now) {
        if (!target) return null;
        if (pauseUntil) { if (now < pauseUntil) return null; pauseUntil = 0; s = 0; lastFix = 0; bumpSaid = false; }
        s += Math.max(0, kmh || 0) / 3.6 * dt;
        if (s > total) { pauseUntil = now + PAUSE_MS; return null; }
        if (now - lastFix < FIX_MS) return null;
        lastFix = now;
        const p = at(s);
        return { lat: p.lat, lon: p.lon, heading: target.heading };
    }
    /** For the page: no coordinates - the kind, how far the place is (m, + ahead), its limit, the state. */
    function info() {
        if (!target) return { kind: 'off', why };
        return { kind, name: NAMES[kind], m: pauseUntil ? null : ROUND(BEFORE_M - s), limit: target.limit || null, len: target.len || null,
            state: pauseUntil ? 'pause' : 'driving' };
    }
    /** (a speed bump's own sign by the road, the camera reads it too: once a pass, 60 m before it) */
    function bumpSign() {
        if (kind !== 'bump' || bumpSaid || pauseUntil) return false;
        const m = BEFORE_M - s;
        if (m <= 60 && m > 0) { bumpSaid = true; return true; }
        return false;
    }
    /** Ahead in m for the light drive's camera light, or null. */
    const ahead = () => (target && !pauseUntil ? BEFORE_M - s : null);
    return { set, step, info, bumpSign, ahead, kind: () => kind };
}

/* ---------------- (1.19.0) BMW's own route's speed cameras ----------------
   As BMW's navigation gives them while a route runs (AK HUD Info's nav.js: Guidance.conclusiveDart, its maneuver the
   union's speedCamera or speedSectionCamera - formattedDistance, speedCameraInfo.cameraIcon, isInsideEvent,
   averageSpeed - and guidanceState ACTIVE): one camera 900 m ahead, nearer with the car's speed; a section's start, then
   inside it its length left and the average so far; passed, a pause, again. Fixed or mobile: only by the icon's name, as
   on the car (road_signs.js cameraKind: a url saying mobile). Info takes the route's before the public list's. */
const ROUTE_NAMES = { fixed: '고정식 단속 (경로)', mobile: '이동식 단속 (경로)', section: '구간 단속 (경로)' };
const ROUTE_AHEAD_M = 900, ROUTE_SECTION_M = 1500, ROUTE_PAUSE_MS = 4000, ROUTE_SEND_MS = 1000;
function makeRoute() {
    let kind = 'off', m = 0, inside = false, done = 0, insideMs = 0, pauseUntil = 0, sentAt = 0, wasOn = false;
    const icon = (k) => ({ cameraIcon: { id: 'demo_' + k, url: 'demo/route_camera_' + (k === 'mobile' ? 'mobile' : k) + '.png' } });
    const dist = (x) => ({ distance: String(Math.max(0, Math.round(x / 10) * 10)), unit: 'METER' });
    function set(k) { kind = ROUTES.indexOf(k) >= 0 ? k : 'off'; m = ROUTE_AHEAD_M; inside = false; done = 0; insideMs = 0; pauseUntil = 0; sentAt = 0; }
    /** Moved on (dt s, km/h): { state, dart } when one is due (once a second; off: once, the route ended), else null. */
    function step(dt, kmh, now) {
        if (kind === 'off') { if (!wasOn) return null; wasOn = false; return { state: 'INACTIVE', dart: {} }; }
        wasOn = true;
        if (pauseUntil) { if (now < pauseUntil) return now - sentAt >= ROUTE_SEND_MS ? (sentAt = now, { state: 'ACTIVE', dart: {} }) : null; set(kind); }
        const v = Math.max(0, kmh || 0) / 3.6 * dt;
        if (!inside) { m -= v; if (m <= 0) { if (kind === 'section') { inside = true; m = 0; } else pauseUntil = now + ROUTE_PAUSE_MS; } }
        else { done += v; insideMs += dt * 1000; if (done >= ROUTE_SECTION_M) pauseUntil = now + ROUTE_PAUSE_MS; }
        if (now - sentAt < ROUTE_SEND_MS) return null;
        sentAt = now;
        if (pauseUntil) return { state: 'ACTIVE', dart: {} };
        const body = kind === 'section'
            ? { formattedDistance: dist(inside ? ROUTE_SECTION_M - done : m), speedCameraInfo: icon('section'), isInsideEvent: inside,
                averageSpeed: inside && insideMs > 0 ? Math.round(done / (insideMs / 1000) * 3.6) : 0 }
            : { formattedDistance: dist(m), speedCameraInfo: icon(kind), isInsideEvent: false };
        return { state: 'ACTIVE', dart: { maneuver: { [kind === 'section' ? 'speedSectionCamera' : 'speedCamera']: body } } };
    }
    /** For the page: the kind, how far, inside a section its length left and the average. */
    function info() {
        if (kind === 'off') return { kind };
        return { kind, name: ROUTE_NAMES[kind], state: pauseUntil ? 'pause' : inside ? 'inside' : 'ahead', m: Math.round(Math.max(0, m) / 10) * 10,
            left: inside ? Math.round(Math.max(0, ROUTE_SECTION_M - done) / 10) * 10 : null,
            avg: inside && insideMs > 0 ? Math.round(done / (insideMs / 1000) * 3.6) : null };
    }
    return { set, step, info, kind: () => kind };
}

module.exports = { ROUTES, makeRoute, SIGNS, TYPES, SIDES, XS, DRIVES, DEFAULT, clean, signEvent, signsEvent, MAX_TOGETHER, AUTO_MS, AUTO_SIGNS, makeDrive, NAMES };
