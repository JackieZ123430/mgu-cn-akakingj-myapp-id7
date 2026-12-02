// road.js - the panel's road (1.17.0): the warning signs the front camera reads, where each stands (right, overhead,
// left, a side road's), how far ahead - one press, one sign passed, as the car's camera sends it; the demo's own round
// of signs; and the public lists' drive: the car driven past a speed camera, a section's start, a child zone's camera,
// a speed bump or a traffic light of the lists AK HUD Info has (demo/road.js on the server). Only the kind, the
// distance and the limit come here: never the place itself.
const SIGNS = [
  ['DS_ONE_BUMP', '과속방지턱'], ['DS_PEDESTRIAN_CROSSING', '횡단보도'], ['DS_CHILDREN', '어린이 보호'], ['DS_CROSS_ROAD', '교차로'],
  ['DS_BEND_LEFT', '좌로 굽은 도로'], ['DS_BEND_RIGHT', '우로 굽은 도로'], ['DS_DOUBLE_BEND_LEFT_FIRST', '이중 굽은 도로'],
  ['DS_ROAD_FROM_LEFT__DEGREE', '좌합류'], ['DS_ROAD_FROM_RIGHT__DEGREE', '우합류'], ['DS_ROAD_NARROW_BOTH_SIDES', '도로 폭 좁아짐'],
  ['DS_ROAD_WORKS', '공사 중'], ['DS_TRAFFIC_LIGHT', '신호기'], ['DS_SPLIPPERY_ROAD', '미끄러운 도로'], ['DS_ANIMAL_CROSSING', '야생동물'],
  ['DS_RIGHT_DOWNWARDS', '내리막'], ['DS_RIGHT_UPWARDS', '오르막'], ['DS_TRAIN_CROSS', '철길 건널목'], ['DS_TWO_WAY_TRAFFIC', '양측방 통행'],
  ['DS_BYCICLE_CROSSING', '자전거'], ['DS_RIVER_BANK', '강변도로'], ['DS_CROSS_ROAD_SMALL_ROAD', '우선도로'], ['DS_LOW_FLYING_AIRCRAFT', '비행기'],
  ['STOP_SIGN', '일시정지'], ['GIVE_WAY', '양보'], ['NO_ENTRY', '진입금지'], ['VEHICLES_PROHIBITED', '자동차 통행금지'], ['ALL_VEHICLES_PROHIBITED', '통행금지'],
  ['ROUNDABOUT_SIGN', '회전교차로'], ['NO_STANDING_ANYTIME', '주정차 금지'], ['NO_PASSING_SIGN', '앞지르기 금지'], ['WITHDRAWAL_NO_PASSING_SIGN', '앞지르기 해제'],
];
const SIDES = [['right', '오른쪽'], ['overhead', '머리 위'], ['left', '왼쪽 (중앙분리대)'], ['side', '옆길 (안 보임)']];
const SIDE_KO = { right: '오른쪽', overhead: '머리 위', left: '왼쪽', side: '옆길' };
const XS = [[30, '30 m'], [60, '60 m'], [100, '100 m']];
const DRIVES = [['off', '끔'], ['cam', '고정식 카메라'], ['section', '구간 단속'], ['child', '어린이 보호구역'], ['bump', '과속방지턱'], ['light', '신호등']];

// (1.18.0) several in one event, as the car sends two on one pole: 3 at most (AK HUD Info shows 3; AK Cluster Layouts
// and ID8 2 - the first ones), each with the place and distance chosen when it was picked
const MAX_TOGETHER = 3;
const NAME = Object.fromEntries(SIGNS);

export function makeRoad({ $, el, send, seg, segSync }) {
  let multi = false, pick = [], side = 'right', x = 60, auto = false;
  seg($('#roadSideSeg'), SIDES, (v) => send({ t: 'road', op: 'side', v }));
  seg($('#roadXSeg'), XS, (v) => send({ t: 'road', op: 'x', v }));
  seg($('#roadAutoSeg'), [[false, '끔'], [true, '켬 (8초마다)']], (v) => send({ t: 'road', op: 'auto', v }));
  seg($('#roadDriveSeg'), DRIVES, (v) => send({ t: 'road', op: 'drive', v }));
  seg($('#roadRouteSeg'), [['off', '끔'], ['fixed', '고정식'], ['mobile', '이동식'], ['section', '구간 단속']], (v) => send({ t: 'road', op: 'route', v }));
  const pickShow = () => {
    $('#roadSigns').querySelectorAll('button').forEach((b) => b.classList.toggle('on', multi && pick.some((p) => p.type === b.title)));
    $('#roadPick').textContent = !multi ? '' : pick.length ? pick.map((p) => NAME[p.type] + ' (' + SIDE_KO[p.side] + ' ' + p.x + ' m)').join(' + ')
      + (pick.length >= MAX_TOGETHER ? '  · 최대 ' + MAX_TOGETHER + '장' : '') : '표지판을 눌러 고르세요 (최대 ' + MAX_TOGETHER + '장)';
    $('#roadSendMany').disabled = !pick.length;
    $('#roadSendMany').textContent = '함께 보내기' + (pick.length ? ' (' + pick.length + '장)' : '');
    $('#roadMany').style.display = multi ? '' : 'none';
    if (multi) $('#roadMore').open = true;      // (1.21.0: its choice in the folded details, kept in sight while on)
    moreNow();
  };
  // (1.21.0) the folded details' choices now, on their summary
  const moreNow = () => { $('#roadMoreNow').textContent = '· ' + SIDE_KO[side] + ' ' + x + ' m' + (multi ? ' · 여러 장' : '') + (auto ? ' · 자동 순환' : ''); };
  seg($('#roadMultiSeg'), [[false, '한 장씩'], [true, '여러 장 함께']], (v) => { multi = v === true; pick = []; segSync($('#roadMultiSeg'), multi); pickShow(); });
  const press = (type) => {
    if (!multi) { send({ t: 'road', op: 'sign', type }); return; }
    const i = pick.findIndex((p) => p.type === type);
    if (i >= 0) pick.splice(i, 1);
    else if (pick.length < MAX_TOGETHER) pick.push({ type, side, x });
    pickShow();
  };
  $('#roadSigns').replaceChildren(...SIGNS.map(([type, name]) => el('button', { textContent: name, title: type, on: { click: () => press(type) } })));
  $('#roadSendMany').onclick = () => { if (pick.length) send({ t: 'road', op: 'signs', list: pick.slice() }); pick = []; pickShow(); };
  $('#roadClearMany').onclick = () => { pick = []; pickShow(); };
  $('#roadView').onclick = () => send({ t: 'road', op: 'view' });
  segSync($('#roadMultiSeg'), false); pickShow();

  return {
    update(extra, r, speed) {
      const s = (extra && extra.road) || {};
      side = s.side || 'right'; x = s.x || 60;
      segSync($('#roadSideSeg'), side); segSync($('#roadXSeg'), x);
      auto = s.auto === true; moreNow();
      segSync($('#roadAutoSeg'), s.auto === true); segSync($('#roadDriveSeg'), s.drive || 'off'); segSync($('#roadRouteSeg'), s.route || 'off');
      const rc = r && r.route;
      $('#roadRoute').textContent = !rc || rc.kind === 'off' ? '' : rc.name + ' · ' + (rc.state === 'pause' ? '지나옴, 다시 준비'
        : rc.state === 'inside' ? '구간 안 · 남은 ' + rc.left + ' m · 평균 ' + (rc.avg || 0) + ' km/h' : rc.m + ' m 앞')
        + (!(speed > 3) ? ' · 차가 서 있어 거리가 그대로입니다' : '');
      const last = r && r.last;
      const one = (l) => l.name + ' · ' + SIDE_KO[l.side] + ' · ' + l.x + ' m 앞' + (l.side === 'side' ? ' (옆길: 앱이 빼야 정상)' : '');
      $('#roadLast').textContent = !last ? '' : last.list ? '방금 함께: ' + last.list.map(one).join(' + ') : '방금: ' + one(last);
      const d = r && r.drive;
      let t = '';
      if (r && !r.info) t = 'AK HUD Info(myapp-cluster)가 없어 공공데이터 목록을 쓸 수 없습니다';
      else if (d && d.kind !== 'off') {
        t = d.name + (d.limit ? ' · 제한 ' + d.limit : '') + (d.len ? ' · 구간 ' + (d.len / 1000).toFixed(1) + ' km' : '') + ' · '
          + (d.state === 'pause' ? '다시 출발 준비' : d.m > 0 ? d.m + ' m 앞' : -d.m + ' m 지나옴')
          + (!(speed > 3) ? ' · 차가 서 있어 위치가 그대로입니다' : '');
      } else if (d && d.why) t = '못 고름: ' + d.why;
      $('#roadDrive').textContent = t;
    },
  };
}
