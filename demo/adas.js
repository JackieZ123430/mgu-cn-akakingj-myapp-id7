'use strict';
/**
 * demo/adas.js - the road users the car's front camera sees, as the MGU demo makes them (1.16.0): where each is, what
 * it is, and how it moves, for AK Cluster Layouts' ADAS look (adas_feed.js) to read as the car's own signals -
 * demo/preload.js sends them as the camera's events (ObjectRecognitionFrontCamera2: ObjectRecognition and
 * ObjectPosition, about 20 a second), the traffic light ahead (TrafficLightRecognitionFrontCameraLegacy) and the
 * driving assistant's car ahead (GapVehicleAhead DataFrontVehicle).
 *
 *   state (car.json's extra.adas, the panel's):
 *     mode    'off' | 'manual' (placed in the panel, dragged) | 'auto' (the demo's own 24 s scene)
 *     objs    [{ id, type, lat, z, move }]   (manual) type: sedan | truck | bike | cyclist | pedestrian;
 *             lat: m to the right of our lane's middle; z: m ahead of our car's back; move: same | oncoming | stopped | parked
 *     light   none | red | yellow | green
 *     arrow   (1.20.0) the left-turn arrow lit (South Korea's four-lamp light: with red, with green, or alone)
 *     lanes   (1.20.0) the camera's lanes (LaneBoundaries): off | straight | left (a bend to the left) | right |
 *             change (our car crosses a lane to the left, 8 s on, and back to the right, again and again; from
 *             lanesFrom, when it was chosen)
 *     stw     off | green | yellow | red   the steering assist (green: holding the lines; yellow: its first warning,
 *             hands off the wheel; red: its second, or the lines lost)
 *   world(state, now) -> { objs: [{ id, type, lat, z, y, move, tube, cut }], light, arrow, lead, lanes }  what the camera
 *     says now: y the camera's own place to the side (m, + left of our car: on the bend, and as our car changes lanes);
 *     lanes { mode, c (1/m, + left), p (m our car is left of its first lane's middle), bounds [y + left], kinds, n (the
 *     lane changes so far), dir (the last one's) } or null
 *
 * The lanes: 3.5 m wide, ours in the middle (tube ego, |lat| <= 1.75), the next ones left / right, the ones past them
 * left2 / right2. Cutting in / out from how fast an object's lat changes. The car ahead: the nearest one in our lane
 * ahead going our way (a car, a truck, a motorbike).
 */
const LANE = 3.5;
const TYPES = ['sedan', 'truck', 'bike', 'cyclist', 'pedestrian'];
const MOVES = ['same', 'oncoming', 'stopped', 'parked'];
const LIGHTS = ['none', 'red', 'yellow', 'green'];
const STWS = ['off', 'green', 'yellow', 'red'];
const MODES = ['off', 'manual', 'auto'];
const LANE_MODES = ['off', 'straight', 'left', 'right', 'change'];
/* (1.20.0) the bends: a 250 m radius (AK HUD Info's curve under 650 m; Layouts draws up to 40 m); a lane change: 8 s
   each way - 2.5 s straight, 3 s across, 2.5 s in the new lane */
const BEND_C = 1 / 250, CHANGE_S = 8, CROSS_FROM = 2.5, CROSS_S = 3;
const MAX = 16;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (n) => typeof n === 'number' && isFinite(n);

const DEFAULT = () => ({
    mode: 'off', light: 'none', stw: 'off', arrow: false, lanes: 'off',
    objs: [
        { id: 1, type: 'sedan', lat: 0, z: 28, move: 'same' },
        { id: 2, type: 'truck', lat: -LANE, z: 18, move: 'same' },
        { id: 3, type: 'sedan', lat: LANE, z: 6, move: 'same' },
        { id: 4, type: 'bike', lat: LANE, z: 40, move: 'same' },
        { id: 5, type: 'pedestrian', lat: 2 * LANE + 0.8, z: 22, move: 'same' },
    ],
});

/** the panel's state, checked (anything not known: the default's) */
function clean(s) {
    const d = DEFAULT();
    if (!s || typeof s !== 'object') return d;
    const o = {
        mode: MODES.indexOf(s.mode) >= 0 ? s.mode : d.mode,
        light: LIGHTS.indexOf(s.light) >= 0 ? s.light : d.light,
        stw: STWS.indexOf(s.stw) >= 0 ? s.stw : d.stw,
        arrow: s.arrow === true,
        lanes: LANE_MODES.indexOf(s.lanes) >= 0 ? s.lanes : d.lanes,
        lanesFrom: num(s.lanesFrom) ? s.lanesFrom : 0,
        objs: Array.isArray(s.objs) ? s.objs : d.objs,
    };
    const seen = {};
    o.objs = o.objs.filter((x) => x && TYPES.indexOf(x.type) >= 0 && num(x.lat) && num(x.z) && num(x.id) && x.id >= 1 && x.id <= 250 && !seen[x.id] && (seen[x.id] = true))
        .slice(0, MAX).map((x) => ({ id: x.id | 0, type: x.type, lat: clamp(x.lat, -9, 9), z: clamp(x.z, -15, 90), move: MOVES.indexOf(x.move) >= 0 ? x.move : 'same' }));
    return o;
}

/** a change from the panel: { op: add | move | set | del | clear | mode | light | stw, ... } -> the new state */
function apply(s, m) {
    s = clean(s);
    if (m.op === 'mode' && MODES.indexOf(m.v) >= 0) s.mode = m.v;
    else if (m.op === 'light' && LIGHTS.indexOf(m.v) >= 0) s.light = m.v;
    else if (m.op === 'stw' && STWS.indexOf(m.v) >= 0) s.stw = m.v;
    else if (m.op === 'arrow') s.arrow = m.v === true;
    else if (m.op === 'lanes' && LANE_MODES.indexOf(m.v) >= 0) { s.lanes = m.v; s.lanesFrom = Date.now(); }
    else if (m.op === 'add' && TYPES.indexOf(m.type) >= 0 && s.objs.length < MAX) {
        let id = 1;
        while (s.objs.some((x) => x.id === id)) id++;
        s.objs.push({ id, type: m.type, lat: num(m.lat) ? m.lat : 0, z: num(m.z) ? m.z : 20, move: m.type === 'pedestrian' ? 'same' : 'same' });
        if (s.mode === 'off') s.mode = 'manual';
    } else if (m.op === 'move' || m.op === 'set') {
        const o = s.objs.find((x) => x.id === m.id);
        if (o) {
            if (num(m.lat)) o.lat = clamp(m.lat, -9, 9);
            if (num(m.z)) o.z = clamp(m.z, -15, 90);
            if (MOVES.indexOf(m.move) >= 0) o.move = m.move;
            if (TYPES.indexOf(m.type) >= 0) o.type = m.type;
        }
    } else if (m.op === 'del') s.objs = s.objs.filter((x) => x.id !== m.id);
    else if (m.op === 'clear') s.objs = [];
    else if (m.op === 'reset') { const d = DEFAULT(); s.objs = d.objs; }
    return clean(s);
}

/* ---------------- the demo's own scene (mode auto): 24 s, then again ---------------- */
const LOOP = 24;
const ease = (t, a, b) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
function scene(t) {
    const o = [];
    // a box truck ahead in the lane left of ours, keeping about our speed
    o.push({ id: 11, type: 'truck', lat: -LANE, z: 26 + 3 * Math.sin(t / 2.5), move: 'same' });
    // a car far ahead in our lane: the car ahead, till another cuts in
    o.push({ id: 12, type: 'sedan', lat: 0.1, z: 58 - 8 * ease(t, 10, 16) + 8 * ease(t, 20, 24), move: 'same' });
    // a car beside us on the right pulls ahead and cuts in in front of us, then stays there
    const cz = 1 + 10 * ease(t, 1, 6) + 6 * ease(t, 6, 10) + 4 * ease(t, 10, 18);
    o.push({ id: 13, type: 'sedan', lat: LANE * (1 - ease(t, 6.5, 9.5)) + 0.0, z: t > 22 ? cz - 6 * ease(t, 22, 24) : cz, move: 'same' });
    // a motorbike overtaking in the lane left of ours, from behind us
    if (t >= 9 && t < 17) o.push({ id: 14, type: 'bike', lat: -LANE + 0.6, z: -6 + 52 * ease(t, 9, 17), move: 'same' });
    // a car coming towards us two lanes left (the oncoming side): the ADAS look leaves it out
    if (t < 8) o.push({ id: 15, type: 'sedan', lat: -2 * LANE, z: 85 - 95 * (t / 8), move: 'oncoming' });
    // a parked car at the right edge, gone by as we pass it
    if (t >= 12 && t < 20) o.push({ id: 16, type: 'sedan', lat: 2 * LANE + 0.4, z: 60 - 72 * ((t - 12) / 8), move: 'parked' });
    // a cyclist at the road's right edge we come up to and pass
    if (t >= 15 && t < 22) o.push({ id: 17, type: 'cyclist', lat: 2 * LANE - 0.6, z: 30 - 34 * ease(t, 15, 22), move: 'same' });
    // two people crossing far ahead while the light is red
    if (t < 6) {
        o.push({ id: 18, type: 'pedestrian', lat: 6 - 11 * ease(t, 0, 6), z: 46, move: 'same' });
        o.push({ id: 19, type: 'pedestrian', lat: -6.5 + 8 * ease(t, 0.5, 6), z: 47, move: 'same' });
    }
    const light = t < 6 ? 'red' : t < 18 ? 'green' : t < 20 ? 'yellow' : 'red';
    return { objs: o, light };
}

/* ---------------- (1.20.0) the camera's lanes ---------------- */
/** Our lanes now: the bend (1/m, + left), how far our car is left of its first lane's middle (a lane change: 0 to
 * LANE and back), the lane changes so far and the last one's way. Five lanes as the panel's road, ours the middle. */
function lanesAt(mode, ms) {
    if (mode === 'off') return null;
    const now = Math.max(0, ms);
    const c = mode === 'left' ? BEND_C : mode === 'right' ? -BEND_C : 0;
    let p = 0, n = 0, dir = null;
    if (mode === 'change') {
        const k = Math.floor(now / 1000 / CHANGE_S), t = now / 1000 - k * CHANGE_S, x = ease(t, CROSS_FROM, CROSS_FROM + CROSS_S);
        // (even legs to the left, odd ones back: our car left of the first lane by p; a crossing counted at half way)
        const left = k % 2 === 0;
        p = left ? LANE * x : LANE * (1 - x);
        n = k + (x >= 0.5 ? 1 : 0);
        dir = n ? ((x >= 0.5 ? left : !left) ? 'left' : 'right') : null;
    }
    // the boundaries from our car (m, + left): the five lanes' six lines, our car p left of the first lane's middle
    const bounds = [], kinds = [];
    for (let i = -3; i <= 2; i++) { bounds.push(Math.round(((i + 0.5) * LANE - p) * 100) / 100); kinds.push(i === -3 || i === 2 ? 'SOLID' : 'DASHED'); }
    return { mode, c, p, bounds, kinds, n, dir, width: LANE };
}
/** The camera's place to the side of a road user (m, + left of our car): the bend's c z^2 / 2 and our car's p. */
const camY = (L, lat, z) => Math.round((-lat - (L ? L.p : 0) + (L ? L.c * Math.max(0, z) * Math.max(0, z) / 2 : 0)) * 100) / 100;

/* ---------------- what the camera says ---------------- */
const tubeOf = (lat) => { const a = Math.abs(lat); if (a <= LANE / 2) return 'ego'; if (a <= LANE * 1.5) return lat < 0 ? 'left' : 'right'; if (a <= LANE * 2.5) return lat < 0 ? 'left2' : 'right2'; return null; };
const last = {};          // id -> { lat, at } (how fast it moves aside)
function world(s, now) {
    s = clean(s);
    const L = lanesAt(s.lanes, now - (s.lanesFrom || 0));
    if (s.mode === 'off') return { objs: [], light: 'none', arrow: false, lead: null, stw: s.stw, lanes: L };
    const t = (now / 1000) % LOOP;
    const sc = s.mode === 'auto' ? scene(t) : { objs: s.objs, light: s.light };
    const objs = sc.objs.map((o) => {
        const p = last[o.id], dt = p ? (now - p.at) / 1000 : 0;
        // (m/s aside, smoothed: a drag's steps or the scene's curve)
        const vy = p && dt > 0 && dt < 1 ? 0.6 * p.vy + 0.4 * (o.lat - p.lat) / dt : 0;
        last[o.id] = { lat: o.lat, at: now, vy };
        // (1.20.0: its lane from our car - one over once our car has changed lanes)
        const tube = tubeOf(o.lat + (L ? L.p : 0));
        let cut = null;
        if (Math.abs(vy) > 0.35 && o.move !== 'parked') {
            const towards = (o.lat > 0 && vy < 0) || (o.lat < 0 && vy > 0);
            if (towards && Math.abs(o.lat) > 0.4 && Math.abs(o.lat) < LANE * 1.5) cut = o.lat > 0 ? 'in_right' : 'in_left';
            else if (!towards && Math.abs(o.lat) < LANE) cut = o.lat > 0 ? 'out_right' : 'out_left';
        }
        return { id: o.id, type: o.type, lat: o.lat, z: o.z, y: camY(L, o.lat, o.z), move: o.move, tube, cut };
    });
    Object.keys(last).forEach((k) => { if (now - last[k].at > 3000) delete last[k]; });
    const ahead = objs.filter((o) => o.tube === 'ego' && o.z > 0 && (o.move === 'same' || o.move === 'stopped') && /sedan|truck|bike/.test(o.type)).sort((a, b) => a.z - b.z)[0];
    return { objs, light: s.mode === 'auto' ? sc.light : s.light, arrow: s.arrow, lead: ahead ? ahead.id : null, stw: s.stw, lanes: L };
}

module.exports = { LANE, TYPES, MOVES, LIGHTS, STWS, MODES, LANE_MODES, BEND_C, CHANGE_S, DEFAULT, clean, apply, world, lanesAt, LOOP };
