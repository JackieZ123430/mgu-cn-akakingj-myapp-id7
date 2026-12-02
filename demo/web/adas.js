// adas.js - the panel's road from above (1.16.0): the road users the car's front camera sees, as the demo sends them to
// the apps (demo/adas.js on the server, demo/preload.js as the camera's events) - cars, trucks, motorbikes, cyclists,
// people, where they are (m to the right of our lane's middle, m ahead of our car's back), how they move; the light
// ahead and the steering assist. Placed by hand (add, drag, take away) or the demo's own scene. AK Cluster Layouts'
// ADAS look on the cluster then shows how it reads them (its Settings > ADAS: the camera's road users on).
const FONT = 'Segoe UI, "Malgun Gothic", Arial, sans-serif';
const LANE = 3.5, LAT = 9.5, Z0 = -12, Z1 = 90;
const SIZE = { sedan: [1.9, 4.7], truck: [2.5, 9], bike: [0.8, 2.2], cyclist: [0.7, 1.8], pedestrian: [0.7, 0.7] };
const NAME = { sedan: '승용차', truck: '트럭·버스', bike: '오토바이', cyclist: '자전거', pedestrian: '사람' };
const MOVE_NAME = { same: '같은 방향', oncoming: '마주 오는', stopped: '멈춤', parked: '주차' };
const TONE = { sedan: '#9fb4cc', truck: '#c9a46a', bike: '#d98fd0', cyclist: '#8fd6a8', pedestrian: '#f0d27a' };
const LIGHT = { red: '#ff3b30', yellow: '#ffcc00', green: '#34c759' };
const STW = { green: '#34c759', yellow: '#ffcc00', red: '#ff3b30' };

export function makeAdas({ $, el, send, seg, segSync }) {
  const cv = $('#adasMap'), c = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  const X = (lat) => W / 2 + lat * (W / (2 * LAT));
  const Y = (z) => H - (z - Z0) * (H / (Z1 - Z0));
  const LAT_OF = (x) => (x - W / 2) * (2 * LAT) / W;
  const Z_OF = (y) => Z0 + (H - y) * (Z1 - Z0) / H;
  let state = null, world = null, sel = null, drag = null, sendAt = 0, pend = null;

  seg($('#adasModeSeg'), [['off', '끔'], ['manual', '직접 배치'], ['auto', '자동 장면']], (v) => send({ t: 'adas', op: 'mode', v }));
  seg($('#adasLightSeg'), [['none', '없음'], ['red', '빨강'], ['yellow', '노랑'], ['green', '초록']], (v) => send({ t: 'adas', op: 'light', v }));
  // (1.20.0) the left-turn arrow; the camera's lanes
  seg($('#adasArrowSeg'), [[false, '끔'], [true, '켬']], (v) => send({ t: 'adas', op: 'arrow', v }));
  seg($('#adasLanesSeg'), [['off', '끔'], ['straight', '직선'], ['left', '왼쪽으로 굽음'], ['right', '오른쪽으로 굽음'], ['change', '차선 변경 (왼쪽 · 오른쪽 반복)']], (v) => send({ t: 'adas', op: 'lanes', v }));
  seg($('#adasStwSeg'), [['off', '끔'], ['green', '녹색 (차선 인식)'], ['yellow', '노랑 (손 뗌 1차)'], ['red', '빨강 (2차 · 차선 잃음)']], (v) => send({ t: 'adas', op: 'stw', v }));
  seg($('#adasMoveSeg'), Object.keys(MOVE_NAME).map((k) => [k, MOVE_NAME[k]]), (v) => { if (sel) send({ t: 'adas', op: 'set', id: sel, move: v }); });
  // (where each kind is put first: a person and a cyclist at the road's right edge, the rest in our lane ahead)
  const PLACE = { sedan: [0, 30], truck: [-LANE, 26], bike: [LANE, 22], cyclist: [2 * LANE - 0.4, 18], pedestrian: [2 * LANE + 1.2, 24] };
  $('#adasAdd').replaceChildren(...Object.keys(NAME).map((k) => el('button', { textContent: '+ ' + NAME[k], on: { click: () => {
    const objs = (state && state.objs) || [];
    let [lat, z] = PLACE[k];
    while (objs.some((o) => Math.abs(o.lat - lat) < 1 && Math.abs(o.z - z) < 4)) z += 6;
    send({ t: 'adas', op: 'add', type: k, lat, z: Math.min(z, 85) });
  } } })));
  $('#adasDel').onclick = () => { if (sel) { send({ t: 'adas', op: 'del', id: sel }); sel = null; } };
  $('#adasClear').onclick = () => { send({ t: 'adas', op: 'clear' }); sel = null; };
  $('#adasReset').onclick = () => { send({ t: 'adas', op: 'reset' }); sel = null; };
  $('#adasView').onclick = () => send({ t: 'adasView' });

  const shown = () => {
    if (!state || state.mode === 'off') return [];
    if (state.mode === 'auto') return (world && world.objs) || [];
    // (placed by hand: as the hand has it while dragging; lanes, cut in / out from the server's)
    const byId = {};
    ((world && world.objs) || []).forEach((o) => { byId[o.id] = o; });
    return (state.objs || []).map((o) => Object.assign({}, byId[o.id] || {}, o, drag && drag.id === o.id ? { lat: drag.lat, z: drag.z } : {}));
  };
  function body(o, x, y, w, h) {
    c.save(); c.translate(x, y);
    if (o.move === 'oncoming') c.rotate(Math.PI);
    if (o.type === 'pedestrian') {
      c.fillStyle = TONE.pedestrian; c.beginPath(); c.arc(0, -3, 3.2, 0, 7); c.fill();
      c.fillRect(-2.5, 0, 5, 7);
    } else {
      c.fillStyle = TONE[o.type] || '#aaa';
      const r = Math.min(w, h) * 0.3;
      c.beginPath(); c.roundRect ? c.roundRect(-w / 2, -h / 2, w, h, r) : c.rect(-w / 2, -h / 2, w, h); c.fill();
      // (its front: a darker windscreen)
      if (o.type === 'sedan' || o.type === 'truck') { c.fillStyle = 'rgba(20,28,40,.55)'; c.fillRect(-w / 2 + 2, -h / 2 + 2, w - 4, Math.max(2, h * 0.18)); }
    }
    c.restore();
  }
  // (1.20.0) the camera's lanes (world.lanes): the road bent as they are (m + left z m ahead), our car where it is in them
  const LANE_KO = { straight: '직선', left: '왼쪽으로 굽음', right: '오른쪽으로 굽음', change: '차선 변경' };
  const lanesNow = () => (world && world.lanes) || null;
  const bendAt = (z) => { const L = lanesNow(); return L ? L.c * Math.max(0, z) * Math.max(0, z) / 2 : 0; };
  const XB = (lat, z) => X(lat - bendAt(z));
  function line(lat, stroke) {
    c.beginPath();
    for (let y = H; y >= 0; y -= 8) { const z = Z_OF(y), x = XB(lat, z); if (y === H) c.moveTo(x, y); else c.lineTo(x, y); }
    if (stroke) c.stroke();
  }
  function draw() {
    c.clearRect(0, 0, W, H);
    // the road: five lanes, ours in the middle; the edges; every 20 m
    c.fillStyle = '#1b2027';
    if (lanesNow()) {
      c.beginPath();
      for (let y = H; y >= 0; y -= 8) { const z = Z_OF(y); if (y === H) c.moveTo(XB(-2.5 * LANE, z), y); else c.lineTo(XB(-2.5 * LANE, z), y); }
      for (let y = 0; y <= H; y += 8) c.lineTo(XB(2.5 * LANE, Z_OF(y)), y);
      c.closePath(); c.fill();
    } else c.fillRect(X(-2.5 * LANE), 0, X(2.5 * LANE) - X(-2.5 * LANE), H);
    const on = state && state.mode !== 'off';
    // (our lane's lines in the steering assist's colour, as the ADAS look draws them with the cruise control on)
    const tone = on && STW[state.stw] ? STW[state.stw] : null;
    if (tone) { c.fillStyle = tone; c.globalAlpha = 0.13; c.fillRect(X(-LANE / 2), 0, X(LANE / 2) - X(-LANE / 2), H); c.globalAlpha = 1; }
    for (let i = -2; i <= 3; i++) {
      const lat = (i - 0.5) * LANE, x = X(lat), edge = i === -2 || i === 3, ours = i === 0 || i === 1;
      c.strokeStyle = ours && tone ? tone : edge ? '#c8ccd2' : '#7d8590'; c.lineWidth = ours && tone ? 2.5 : edge ? 2 : 1.2;
      c.setLineDash(edge || (ours && tone) ? [] : [8, 9]);
      if (lanesNow()) line(lat, true); else { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke(); }
    }
    c.setLineDash([]);
    c.font = '10px ' + FONT; c.fillStyle = '#7d8590'; c.textAlign = 'left'; c.textBaseline = 'middle';
    for (let z = 20; z < Z1; z += 20) { const y = Y(z); c.fillRect(2, y, 6, 1); c.fillText(z + ' m', 10, y); }
    // our car (its back at 0)
    const ox = X(-((lanesNow() && lanesNow().p) || 0)), oy0 = Y(0), oy1 = Y(4.7);
    c.strokeStyle = '#4ea1ff'; c.fillStyle = '#1f3550'; c.lineWidth = 2;
    c.beginPath(); c.roundRect ? c.roundRect(ox - 1.9 * W / (4 * LAT), oy1, 1.9 * W / (2 * LAT), oy0 - oy1, 4) : c.rect(ox - 1.9 * W / (4 * LAT), oy1, 1.9 * W / (2 * LAT), oy0 - oy1); c.fill(); c.stroke();
    c.fillStyle = '#cfe3ff'; c.textAlign = 'center'; c.fillText('내 차', ox, oy0 + 9);
    // the light ahead
    if (on && world && LIGHT[world.light]) {
      c.fillStyle = '#0d1014'; c.fillRect(W - 30, 8, 22, 46);
      ['red', 'yellow', 'green'].forEach((k, i) => { c.fillStyle = world.light === k ? LIGHT[k] : '#2a2f36'; c.beginPath(); c.arc(W - 19, 17 + i * 14, 5, 0, 7); c.fill(); });
      // (1.20.0) the left-turn arrow below them
      c.fillStyle = '#0d1014'; c.fillRect(W - 30, 54, 22, 14);
      c.fillStyle = world.arrow ? LIGHT.green : '#2a2f36'; c.font = 'bold 12px ' + FONT; c.textAlign = 'center'; c.fillText('←', W - 19, 61);
    }
    const L = lanesNow();
    if (L) { c.fillStyle = '#9aa4ae'; c.font = '10px ' + FONT; c.textAlign = 'right'; c.fillText('차선: ' + (LANE_KO[L.mode] || L.mode) + (L.mode === 'change' ? (L.p > 0.05 && L.p < LANE - 0.05 ? ' · 건너는 중' : L.p >= LANE - 0.05 ? ' · 왼쪽 차선' : ' · 처음 차선') : ''), W - 36, H - 8); }
    if (!on) { c.fillStyle = 'rgba(0,0,0,.55)'; c.fillRect(0, 0, W, H); c.fillStyle = '#c9d1d9'; c.font = '13px ' + FONT; c.textAlign = 'center'; c.fillText(L ? '차·사람 끔 - 차선만 보냅니다' : '끔 - 카메라가 보는 것 없음', W / 2, H / 2); return; }
    shown().forEach((o) => {
      const [bw, bl] = SIZE[o.type] || [1.8, 4.5];
      const x = XB(o.lat, o.z), y = (Y(o.z) + Y(o.z + bl)) / 2, w = Math.max(5, bw * W / (2 * LAT)), h = Math.max(5, Y(o.z) - Y(o.z + bl));
      const seen = o.z > 0;
      c.globalAlpha = seen ? 1 : 0.35;
      body(o, x, y, w, h);
      c.globalAlpha = 1;
      // the car ahead (the driving assistant's), the one picked
      if (world && world.lead === o.id) { c.strokeStyle = '#34c759'; c.lineWidth = 2; c.strokeRect(x - w / 2 - 3, y - h / 2 - 3, w + 6, h + 6); }
      if (sel === o.id) { c.strokeStyle = '#4ea1ff'; c.lineWidth = 1.5; c.setLineDash([3, 3]); c.strokeRect(x - w / 2 - 6, y - h / 2 - 6, w + 12, h + 12); c.setLineDash([]); }
      // what moves it: parked, coming towards us, cutting in / out
      c.font = '9px ' + FONT; c.textAlign = 'center'; c.fillStyle = '#e6edf3';
      const tag = o.move === 'parked' ? 'P' : o.move === 'oncoming' ? '↓' : o.move === 'stopped' ? '■' : '';
      if (tag) c.fillText(tag, x + w / 2 + 7, y);
      if (o.cut) { c.fillStyle = '#ffcc00'; c.fillText(/left$/.test(o.cut) ? (/^in/.test(o.cut) ? '→' : '←') : (/^in/.test(o.cut) ? '←' : '→'), x, y - h / 2 - 7); }
    });
    if (state.mode === 'auto') { c.fillStyle = '#9aa4ae'; c.font = '10px ' + FONT; c.textAlign = 'left'; c.fillText('자동 장면 (24초 반복)', 6, H - 8); }
  }
  function info() {
    const o = sel && state && (state.objs || []).find((x) => x.id === sel);
    const w = o && ((world && world.objs) || []).find((x) => x.id === o.id);
    $('#adasSel').textContent = o ? NAME[o.type] + ' #' + o.id + ' · 옆 ' + o.lat.toFixed(1) + ' m · 앞 ' + o.z.toFixed(1) + ' m' + (world && world.lead === o.id ? ' · 앞차' : '') + (w && w.cut ? ' · ' + (/^in/.test(w.cut) ? '끼어들기' : '빠지기') : '') : (state && state.mode === 'manual' ? '차나 사람을 눌러 고르고 끌어 옮깁니다' : '');
    segSync($('#adasMoveSeg'), o ? o.move : '');
    $('#adasPick').style.display = state && state.mode === 'manual' ? '' : 'none';
  }
  // (dragging: placed by hand only; a lane's middle catches it within half a metre)
  const snap = (lat) => { const m = Math.round(lat / LANE) * LANE; return Math.abs(lat - m) < 0.5 ? m : Math.round(lat * 10) / 10; };
  const flush = () => { if (!pend) return; send(pend); pend = null; sendAt = performance.now(); };
  cv.addEventListener('pointerdown', (e) => {
    if (!state || state.mode !== 'manual') return;
    const r = cv.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width, py = (e.clientY - r.top) * H / r.height;
    const hit = shown().slice().reverse().find((o) => { const [bw, bl] = SIZE[o.type] || [1.8, 4.5]; return Math.abs(px - X(o.lat)) < Math.max(10, bw * W / (4 * LAT) + 4) && py <= Y(o.z) + 6 && py >= Y(o.z + bl) - 6; });
    sel = hit ? hit.id : null;
    if (hit) { drag = { id: hit.id, lat: hit.lat, z: hit.z, dx: LAT_OF(px) - hit.lat, dz: Z_OF(py) - hit.z }; cv.setPointerCapture(e.pointerId); }
    info(); draw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = cv.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width, py = (e.clientY - r.top) * H / r.height;
    drag.lat = Math.max(-9, Math.min(9, snap(LAT_OF(px) - drag.dx)));
    drag.z = Math.max(-12, Math.min(88, Math.round((Z_OF(py) - drag.dz) * 2) / 2));
    pend = { t: 'adas', op: 'move', id: drag.id, lat: drag.lat, z: drag.z };
    if (performance.now() - sendAt > 60) flush();
    draw();
  });
  const end = () => { if (!drag) return; flush(); const o = state && (state.objs || []).find((x) => x.id === drag.id); if (o) { o.lat = drag.lat; o.z = drag.z; } drag = null; info(); draw(); };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);

  return {
    update(extra, w) {
      state = extra && extra.adas ? extra.adas : null; world = w || null;
      if (sel && state && !(state.objs || []).some((o) => o.id === sel)) sel = null;
      segSync($('#adasModeSeg'), state ? state.mode : 'off');
      segSync($('#adasLightSeg'), state ? state.light : 'none');
      segSync($('#adasStwSeg'), state ? state.stw : 'off');
      segSync($('#adasArrowSeg'), state ? state.arrow === true : false);
      segSync($('#adasLanesSeg'), state ? state.lanes || 'off' : 'off');
      if (!drag) info();
      draw();
    },
  };
}
