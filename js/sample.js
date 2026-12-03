// サンプルの旅（初回起動時・「サンプルを追加」で生成）。写真は canvas で描いた風景イラスト。
import { db, addMediaFiles } from './db.js';
import { ymd } from './ui.js';

const SCENES = [
  { name: '清水の舞台', sky: ['#f6c28b', '#e2725b'], sun: '#fff1c1', hills: ['#9b3d2f', '#6e2a24', '#3d1a1c'], leaves: '#e8572e', caption: '清水の舞台から。紅葉が見頃でした' },
  { name: '嵐山の竹林', sky: ['#cfe8d5', '#7fb59a'], sun: '#f7f7e8', hills: ['#4f7d5c', '#2f5a3e', '#1b3a28'], bamboo: true, caption: '竹林の小径。朝いちばんは人が少ない' },
  { name: '鴨川の夕暮れ', sky: ['#fbd3a5', '#b36aa0'], sun: '#ffe2b0', hills: ['#6b4a7a', '#4a3360', '#2b1f3f'], river: true, caption: '鴨川で夕焼け' },
  { name: '伏見稲荷', sky: ['#ffe0c2', '#f29e6b'], sun: '#fff5dc', hills: ['#a33b2b', '#7a2a22', '#3f1d1a'], torii: true, caption: '千本鳥居をくぐって' },
  { name: '金閣寺', sky: ['#bfe1f2', '#5c9fcb'], sun: '#ffffff', hills: ['#5a7f4a', '#3d5f35', '#223d22'], pond: true, caption: '鏡湖池に映る金閣' },
  { name: '南禅寺の湯豆腐', sky: ['#efe4d2', '#c9a77c'], sun: '#fffaf0', hills: ['#8a6b4a', '#6b4f36', '#3e2d1f'], tofu: true, caption: 'あたたかい湯豆腐ランチ' },
  { name: '祇園の夜', sky: ['#2a2f5a', '#0f1230'], sun: '#f4f1d0', hills: ['#3a2b45', '#261c30', '#120d18'], lanterns: true, caption: '花見小路の灯り' },
  { name: '哲学の道', sky: ['#fde3c4', '#f0a868'], sun: '#fff7e6', hills: ['#b5552e', '#8a3d22', '#4a2318'], leaves: '#f2a03d', caption: '哲学の道をのんびり散歩' },
];

function rand(seed) { let s = seed; return () => (s = (s * 9301 + 49297) % 233280) / 233280; }

function drawScene(sc, i) {
  const W = 1600, H = 1066;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); const r = rand(i * 97 + 13);
  const sky = g.createLinearGradient(0, 0, 0, H * 0.75);
  sky.addColorStop(0, sc.sky[1]); sky.addColorStop(1, sc.sky[0]);
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  // 太陽/月
  g.fillStyle = sc.sun; g.globalAlpha = 0.9;
  g.beginPath(); g.arc(W * (0.25 + r() * 0.5), H * (0.2 + r() * 0.15), 70 + r() * 40, 0, Math.PI * 2); g.fill();
  g.globalAlpha = 1;
  // 山並み（3 層）
  sc.hills.forEach((col, k) => {
    g.fillStyle = col; g.beginPath(); g.moveTo(0, H);
    const base = H * (0.45 + k * 0.13);
    for (let x = 0; x <= W; x += 40) g.lineTo(x, base - Math.sin(x / (180 + k * 60) + i + k) * (60 - k * 12) - r() * 18);
    g.lineTo(W, H); g.closePath(); g.fill();
  });
  if (sc.leaves) { // 紅葉の葉
    for (let n = 0; n < 160; n++) {
      g.fillStyle = sc.leaves; g.globalAlpha = 0.5 + r() * 0.5;
      g.beginPath(); g.arc(r() * W, r() * H * 0.7, 6 + r() * 16, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
  }
  if (sc.bamboo) {
    for (let n = 0; n < 22; n++) {
      const x = r() * W, w = 14 + r() * 22;
      g.fillStyle = `rgba(30,70,40,${0.5 + r() * 0.5})`; g.fillRect(x, 0, w, H);
      g.fillStyle = 'rgba(0,0,0,.25)';
      for (let y = 80 + r() * 60; y < H; y += 140 + r() * 40) g.fillRect(x, y, w, 5);
    }
  }
  if (sc.river) {
    const rv = g.createLinearGradient(0, H * 0.78, 0, H);
    rv.addColorStop(0, 'rgba(255,210,170,.75)'); rv.addColorStop(1, 'rgba(90,60,110,.9)');
    g.fillStyle = rv; g.fillRect(0, H * 0.8, W, H * 0.2);
  }
  if (sc.torii) {
    for (let n = 0; n < 7; n++) {
      const s = 1 - n * 0.12, cx = W / 2, top = H * 0.3 + n * 40, w = 700 * s, h = 640 * s;
      g.fillStyle = n % 2 ? '#c2361f' : '#d9452b';
      g.fillRect(cx - w / 2, top, w, 34 * s); g.fillRect(cx - w / 2 + 40 * s, top + 70 * s, w - 80 * s, 22 * s);
      g.fillRect(cx - w / 2 + 70 * s, top, 34 * s, h); g.fillRect(cx + w / 2 - 104 * s, top, 34 * s, h);
    }
  }
  if (sc.pond) {
    g.fillStyle = 'rgba(90,150,190,.85)'; g.fillRect(0, H * 0.72, W, H * 0.28);
    g.fillStyle = '#d4a63a'; g.fillRect(W * 0.42, H * 0.5, W * 0.16, H * 0.2);
    g.fillStyle = '#3b2a1a'; g.beginPath(); g.moveTo(W * 0.38, H * 0.5); g.lineTo(W * 0.5, H * 0.42); g.lineTo(W * 0.62, H * 0.5); g.fill();
    g.globalAlpha = 0.35; g.fillStyle = '#d4a63a'; g.fillRect(W * 0.42, H * 0.72, W * 0.16, H * 0.16); g.globalAlpha = 1;
  }
  if (sc.tofu) {
    g.fillStyle = '#3a2a1e'; g.beginPath(); g.ellipse(W / 2, H * 0.72, 480, 170, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f3efe6';
    for (let n = 0; n < 6; n++) g.fillRect(W / 2 - 300 + (n % 3) * 210, H * 0.62 + Math.floor(n / 3) * 90, 170, 70);
  }
  if (sc.lanterns) {
    for (let n = 0; n < 9; n++) {
      const x = 120 + n * 175, y = H * 0.45 + Math.sin(n) * 30;
      const lg = g.createRadialGradient(x, y, 5, x, y, 90);
      lg.addColorStop(0, 'rgba(255,200,120,.9)'); lg.addColorStop(1, 'rgba(255,160,80,0)');
      g.fillStyle = lg; g.fillRect(x - 90, y - 90, 180, 180);
      g.fillStyle = '#ffcf8a'; g.beginPath(); g.ellipse(x, y, 26, 36, 0, 0, Math.PI * 2); g.fill();
    }
  }
  // 粒子感
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.9);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.35)');
  g.fillStyle = v; g.fillRect(0, 0, W, H);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.86));
}

/** サンプルの旅を作成し trip を返す。旅程は今日から 2 週間後の 2 泊 3 日 */
export async function createSampleTrip() {
  const start = new Date(); start.setDate(start.getDate() + 14);
  const d = (n) => { const x = new Date(start); x.setDate(x.getDate() + n); return x; };
  const day = (n) => ymd(d(n));
  const at = (n, hh, mm = 0) => { const x = d(n); x.setHours(hh, mm, 0, 0); return x; };

  const trip = await db.put('trips', {
    title: 'サンプル: 京都 紅葉旅', destination: '京都', startDate: day(0), endDate: day(2),
    budget: 80000, notes: 'これはサンプルデータです。自由に編集・削除できます。', createdAt: new Date().toISOString(),
    members: [{ id: 'me', name: 'わたし', color: 'coral' }, { id: 'friend', name: 'ともだち', color: 'sky' }],
  });

  // お金タブ: 出発前に払った予約など（2 人で割り勘）
  const ago = (n) => { const x = new Date(); x.setDate(x.getDate() - n); return ymd(x); };
  const expenses = [
    [ago(6), '新幹線の予約（行き・2人分）', 28340, 'me', '移動'],
    [ago(5), 'ホテル予約（2泊）', 32000, 'friend', '宿泊'],
    [ago(2), '旅行ガイドブック', 1430, 'friend', '買い物'],
    [ago(1), '夕食の予約金', 3000, 'me', '食事'],
  ];
  for (const [date, title, amount, payerId, category] of expenses) {
    await db.put('expenses', { tripId: trip.id, date, title, amount, currency: 'JPY', payerId, splitWith: ['me', 'friend'], category, memo: '', createdAt: new Date().toISOString() });
  }

  const plans = [
    [0, '08:30', '新幹線で京都へ', '東京駅', '移動', 14170],
    [0, '11:00', '清水寺', '清水寺', '観光', 500],
    [0, '12:30', '湯豆腐ランチ', '南禅寺 順正', '食事', 3500],
    [0, '15:00', '哲学の道を散歩', '哲学の道', '観光', 0],
    [0, '18:00', 'ホテルにチェックイン', '京都駅周辺', '宿泊', 16000],
    [1, '07:30', '嵐山の竹林', '竹林の小径', '観光', 0],
    [1, '10:30', '金閣寺', '金閣寺', '観光', 500],
    [1, '17:00', '鴨川で夕焼け', '鴨川デルタ', '観光', 0],
    [1, '19:00', '祇園で夕食', '花見小路', '食事', 6000],
    [2, '08:00', '伏見稲荷大社', '伏見稲荷大社', '観光', 0],
    [2, '12:00', 'お土産を買う', '京都駅 八条口', '買い物', 5000],
    [2, '15:00', '新幹線で帰宅', '京都駅', '移動', 14170],
  ];
  for (const [n, time, title, place, category, cost] of plans) {
    await db.put('plans', { tripId: trip.id, date: day(n), time, title, place, category, cost, memo: '', done: false, order: 0 });
  }
  const pack = ['身分証', '財布', 'スマホ充電器', 'モバイルバッテリー', '歩きやすい靴', '羽織るもの', '折りたたみ傘'];
  for (let i = 0; i < pack.length; i++) await db.put('packing', { tripId: trip.id, text: pack[i], checked: i < 3, order: i });

  // 写真（日ごとに撮影時刻を割り当て）
  const when = [at(0, 11, 20), at(1, 7, 50), at(1, 17, 30), at(2, 8, 40), at(1, 10, 50), at(0, 12, 45), at(1, 20, 10), at(0, 15, 30)];
  const files = [];
  for (let i = 0; i < SCENES.length; i++) {
    const blob = await drawScene(SCENES[i], i);
    files.push(new File([blob], `kyoto-${i + 1}.jpg`, { type: 'image/jpeg', lastModified: when[i].getTime() }));
  }
  const media = await addMediaFiles(trip.id, files);
  for (let i = 0; i < media.length; i++) {
    Object.assign(media[i], { takenAt: when[i].toISOString(), caption: SCENES[i].caption, favorite: [0, 2, 3].includes(i), tags: [SCENES[i].name] });
    await db.put('media', media[i]);
  }
  trip.coverMediaId = media[0].id;
  await db.put('trips', trip);

  const entries = [
    [at(0, 11, 25), '清水の舞台に到着！紅葉がちょうど見頃。', '清水寺', 'wow', [0]],
    [at(0, 12, 50), '湯豆腐がやさしい味でおいしかった。', '南禅寺 順正', 'yum', [5]],
    [at(0, 15, 40), '哲学の道は落ち葉のじゅうたん。', '哲学の道', 'relax', [7]],
    [at(1, 8, 0), '早起きして竹林へ。静かで最高。', '竹林の小径', 'fun', [1]],
    [at(1, 17, 40), '鴨川の夕焼けがきれいすぎる', '鴨川デルタ', 'best', [2, 6]],
    [at(2, 8, 50), '千本鳥居、思ったより長い！', '伏見稲荷大社', 'wow', [3]],
  ];
  for (const [dt, text, place, mood, idx] of entries) {
    await db.put('entries', { tripId: trip.id, datetime: dt.toISOString(), text, place, mood, mediaIds: idx.map((k) => media[k].id) });
  }
  return trip;
}
