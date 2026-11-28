// 가사 영상 만들기 — 모든 처리는 이 브라우저 안에서만 이뤄진다(파일이 밖으로 나가지 않음)
import * as MB from './lib/mediabunny.min.mjs';

let W = 2560, H = 1440;            // 화면 비율에 따라 바뀐다(짧은 변 1440)
const FPS = 30, BITRATE = 6e6, BITRATE_VID = 16e6;     // BITRATE 는 2560x1440 기준, 화면 넓이에 비례해 조정한다
const RATIOS = [['3:2', 2160, 1440], ['16:9', 2560, 1440], ['2:1', 2880, 1440], ['1:1', 1440, 1440], ['2:3', 1440, 2160], ['9:16', 1440, 2560], ['1:2', 1440, 2880]];
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lt = (pc, mo) => [el('span', { className: 'pc', textContent: pc }), el('span', { className: 'mo', textContent: mo })];   // 넓은 화면용 문구, 폰용 짧은 문구
const audio = $('#audio');

const defStyle = () => ({ fC: '#ffffff', oOn: false, oW: 4, oC: '#000000', sOn: true, sD: 3, sB: 8, sC: '#000000', gOn: false, gS: 14, gC: '#ffd27a' });
const S = {
  cues: [],            // { text, start, end }  start/end 는 초, 아직 안 찍었으면 null
  rec: 0,              // 다음에 찍을 줄 번호
  audioFile: null, dur: 0,
  bg: null, bgImg: null, bgT: { zoom: 1, dx: 0, dy: 0 },   // 배경: 화면 크기로 그려 둔 캔버스 / 원본 / 보일 부분
  bgFill: '#000000', bgFillMode: 'color',   // 배경 이미지가 화면을 다 못 채울 때 빈 곳: 단색('color') 또는 같은 그림을 흐리게('blur')
  ratio: '16:9',
  fmt: 'mov',          // 'mov' = 소리 원본 그대로 / 'mp4' = 어디서나 재생되도록 소리를 AAC로 압축
  crop: { on: false, a: 0, b: 0, from: 0, to: 0 },          // 구간 자르기: a~b초(원곡 기준)
  fx: { inType: 'none', inDur: 1.5, inDir: 'lr', outType: 'none', outDur: 2.5, outDir: 'lr', audio: false },
  eq: null,            // { meta, frames[] }
  lv: null,            // 음원 분석 결과(프리셋을 움직이는 데 쓴다)
  sel: 'lyr',
  L: {
    lyr: { ax: .5, ay: 1, mx: 80, my: 120, size: 72, mode: 1, font: '', st: defStyle() },
    eq:  { ax: 0, ay: 1, mx: 60, my: 60, size: 1, st: { ...defStyle(), sOn: false } },
    ttl: { ax: 0, ay: 0, mx: 80, my: 80, size: 56, title: '', artist: '', font: '', st: defStyle() },
  },
  fonts: [],           // { family, name }
  boxes: {},
};

/* ---------- 시간 표기 ---------- */
const fmt = t => t == null ? '' : `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
const parseT = s => { s = s.trim(); if (!s) return null; const p = s.split(':').map(Number); if (p.some(isNaN)) return undefined; return p.reduce((a, v) => a * 60 + v, 0); };
const srtT = t => { const ms = Math.round(t * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
const endOf = i => { const c = S.cues[i]; if (c.end != null) return c.end; for (let j = i + 1; j < S.cues.length; j++) if (S.cues[j].start != null) return S.cues[j].start; return Math.min(c.start + 6, S.dur || c.start + 6); };
const gapAfter = i => { const c = S.cues[i], n = S.cues[i + 1]; return c.end != null && !(n?.start != null && n.start - c.end < .05); };      // 이 줄이 끝난 뒤 다음 줄까지 빈 시간이 있는가
const activeCue = t => S.cues.findIndex((c, i) => c.start != null && t >= c.start && t < endOf(i));

/* ---------- 화면 전환 ---------- */
let step = 1;
function go(n) {
  step = n; audio.volume = 1; if (n !== 1) S.redo = null;
  $$('.step').forEach(b => b.classList.toggle('on', +b.dataset.step === n));
  $$('main > section').forEach(s => s.hidden = s.id !== 's' + n);
  if (n === 1) drawRec();
  if (n === 2) drawTable();
  if (n === 3) { fitStage(); loadAllFonts(); buildPanel(); }
  if (n === 4) { fitStage(); buildOut(); drawSummary(); }
}
$$('.step').forEach(b => b.onclick = () => go(+b.dataset.step));

/* ---------- 재생 막대 ---------- */
const seek = $('#seek');
$('#play').onclick = () => { if (!S.audioFile) return;      // 음원이 없으면 아무것도 하지 않는다(빈 재생기에 시각만 남는 것을 막는다)
  if (audio.paused && step === 4 && S.crop.on) { const { a, b } = span(); if (audio.currentTime < a || audio.currentTime >= b - .05) audio.currentTime = a; } audio.paused ? audio.play() : audio.pause(); };      // 구간 끝에서 다시 누르면 구간 처음부터
audio.onplay = audio.onpause = () => { $('#play').classList.toggle('playing', !audio.paused); $('#live').hidden = audio.paused; };      // 지금 줄 크게 보기는 재생 중에만
audio.onloadedmetadata = () => { S.dur = audio.duration; seek.max = S.dur; };
audio.onerror = () => { if (S.audioFile) alert('음원을 읽지 못했습니다. 다른 파일이나 브라우저(크롬)로 다시 시도해 주세요.'); };
seek.oninput = () => audio.currentTime = +seek.value;

$('#fAudio').onchange = e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;      // 같은 파일을 다시 골라도 다시 읽도록 비운다
  audio.pause(); if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);      // 이전 재생기 상태(시각, 대기 중인 재생)를 지우고 새로 읽는다
  S.audioFile = f; S.dur = 0; audio.src = URL.createObjectURL(f); audio.currentTime = 0; audio.load();
  $('#audioName').textContent = `${f.name} (${(f.size / 1048576).toFixed(1)}MB)`;
  S.lv = null; if (S.eq?.meta.kind === 'live') ensureLevels();
};

/* ---------- 1. 시점 기록 ---------- */
$('#applyLyrics').onclick = () => {
  const lines = $('#lyrics').value.split('\n').map(s => s.trim()).filter(Boolean);
  if (!lines.length) return;
  if (S.cues.some(c => c.start != null) && !confirm('이미 기록한 시점이 있습니다. 가사를 새로 적용하면 시점이 모두 지워집니다. 계속할까요?')) return;
  S.cues = lines.map(text => ({ text, start: null, end: null })); S.rec = 0; drawRec();
};
function stamp() {
  if (S.redo != null) { const c = S.cues[S.redo], t = audio.currentTime; c.start = t; if (c.end != null && c.end <= t) c.end = null; return go(2); }      // 한 줄만 다시 찍는 중: 찍으면 2번 화면으로 돌아간다
  if (!S.audioFile || !S.cues.length) return;
  if (S.rec >= S.cues.length) { const c = S.cues[S.rec - 1]; if (audio.currentTime > c.start) { c.end = audio.currentTime; drawRec(); } return; }      // 모든 줄을 찍은 뒤: 마지막 줄이 사라지는 순간
  const c = S.cues[S.rec]; c.start = audio.currentTime; c.end = null; S.rec++; drawRec();
}
function blank() {
  if (S.redo != null || !S.rec) return; const c = S.cues[S.rec - 1];
  if (audio.currentTime > c.start) { c.end = audio.currentTime; drawRec(true); }
}
function undo() {
  if (S.redo != null) return go(2);
  if (!S.rec) return;
  if (S.rec >= S.cues.length && S.cues[S.rec - 1].end != null) { S.cues[S.rec - 1].end = null; return drawRec(); }      // 마지막 줄 끝부터 되돌린다
  S.rec--;
  const c = S.cues[S.rec]; c.start = c.end = null;
  if (S.rec) S.cues[S.rec - 1].end = null;
  audio.currentTime = S.rec ? S.cues[S.rec - 1].start : 0; drawRec();
}
function drawRec(blanked) {
  const c = S.cues, r = S.redo ?? S.rec;
  $('#recPrev').textContent = c[r - 1] ? c[r - 1].text : '';
  $('#recNow').textContent = c[r] ? c[r].text : (c.length ? (c[r - 1].end == null ? '마지막 줄이 사라질 때 찍기를 누르세요.' : '모든 줄을 찍었습니다. 2번 화면에서 다듬으세요.') : '왼쪽에 음원과 가사를 넣고 가사 적용을 누르세요.');
  $('#recNext').textContent = c[r + 1] ? c[r + 1].text : '';
  $('#recCount').textContent = c.length ? (S.redo != null ? `${r + 1}번째 줄만 다시 찍는 중 · 다른 줄 시점은 그대로` : `${r} / ${c.length}줄`) + (blanked ? ' · 방금 줄을 여기서 지움' : '') : '';
}
$('#bStamp').onclick = stamp; $('#bBlank').onclick = blank; $('#bUndo').onclick = undo;

addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.code === 'Enter') { e.preventDefault(); $('#play').click(); }
  else if (step === 3 && S.sel === 'bg' && S.bgImg && e.code.startsWith('Arrow')) { e.preventDefault(); nudgeBg(e.code === 'ArrowLeft' ? -1 : e.code === 'ArrowRight' ? 1 : 0, e.code === 'ArrowUp' ? -1 : e.code === 'ArrowDown' ? 1 : 0); }
  else if (e.code === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 3);
  else if (e.code === 'ArrowRight') audio.currentTime += 3;
  else if (step === 1 && e.code === 'Space') { e.preventDefault(); stamp(); }
  else if (step === 1 && e.code === 'KeyX') blank();
  else if (step === 1 && e.code === 'Backspace') { e.preventDefault(); undo(); }
});

/* ---------- 2. 세부 수정 ---------- */
function drawTable() {
  const tb = $('#rows'); tb.replaceChildren();
  S.cues.forEach((c, i) => {
    const tIn = (key) => {
      const inp = el('input', { className: 't', value: fmt(key === 'end' && c.start != null && c.end == null ? null : c[key]), placeholder: key === 'end' && c.start != null ? '다음 줄까지' : '' });
      inp.onchange = () => { const v = parseT(inp.value); if (v === undefined) inp.value = fmt(c[key]); else { c[key] = v; if (key === 'start' && v == null) c.end = null; } drawTable(); };
      const nudge = d => el('button', { className: 'mini', textContent: d > 0 ? '+' : '−', title: '0.1초', onclick: () => { const base = c[key] ?? (key === 'end' && c.start != null ? endOf(i) : null); if (base == null) return; c[key] = Math.max(0, +(base + d).toFixed(3)); drawTable(); } });
      const del = key === 'end' ? [el('button', { className: 'mini', innerHTML: ICON.x, title: '끝 시점 지우기(다음 줄이 시작될 때까지 보임)', style: c.end == null ? 'visibility:hidden' : '', onclick: () => { c.end = null; drawTable(); } })] : [];      // 자리는 늘 차지해 줄이 어긋나지 않게
      return el('td', {}, nudge(-.1), inp, nudge(.1), ...del);
    };
    const text = el('input', { className: 'txt', value: c.text }); text.onchange = () => { c.text = text.value; sprites.clear(); };
    tb.append(el('tr', { id: 'row' + i },
      el('td', { className: 'n', textContent: i + 1 }),
      el('td', {}, el('button', { className: 'mini', innerHTML: ICON.play, title: '이 줄부터 듣기', onclick: () => { if (c.start != null) { audio.currentTime = c.start; audio.play(); } } })),
      tIn('start'), tIn('end'), el('td', { className: 'grow' }, text),
      el('td', {},
        el('button', { className: 'mini wide', onclick: () => { audio.currentTime = Math.max(0, (S.cues[i - 1]?.start ?? (c.start ?? 0) - 3)); go(1); S.redo = i; drawRec(); } }, ...lt('이 줄 다시 찍기', '다시 찍기')),
        el('button', { className: 'mini', innerHTML: ICON.trash, title: '줄 삭제', onclick: () => { S.cues.splice(i, 1); if (S.rec > i) S.rec--; sprites.clear(); drawTable(); } }))));
  });
}
$('#addRow').onclick = () => { S.cues.push({ text: '', start: null, end: null }); drawTable(); };
const shiftAll = d => { S.cues.forEach(c => { if (c.start != null) c.start = Math.max(0, c.start + d); if (c.end != null) c.end = Math.max(0, c.end + d); }); drawTable(); };
$('#shiftM').onclick = () => shiftAll(-.1); $('#shiftP').onclick = () => shiftAll(.1);

function makeSrt(a = 0, b = Infinity) {      // a~b 구간만, 시각은 a를 0으로 삼아 내보낸다
  const rows = S.cues.map((c, i) => ({ s: c.start, e: c.start == null ? 0 : endOf(i), text: c.text })).filter(r => r.s != null && r.text)
    .map(r => ({ ...r, s: Math.max(r.s, a), e: Math.min(r.e, b) })).filter(r => r.e - r.s > (a > 0 ? .3 : .05)).sort((x, y) => x.s - y.s);
  return rows.map((r, n) => `${n + 1}\n${srtT(r.s - a)} --> ${srtT(r.e - a)}\n${r.text}\n`).join('\n');
}
const save = (blob, name) => { const a = el('a', { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
const baseName = () => (S.audioFile ? S.audioFile.name.replace(/\.[^.]+$/, '') : 'lyrics');
$('#srtDown').onclick = () => save(new Blob([makeSrt()], { type: 'text/plain' }), baseName() + '.srt');
$('#fSrt').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  const cues = [], ts = s => { const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0').slice(0, 3) / 1000 : null; };
  for (const blk of (await f.text()).replace(/\r/g, '').split(/\n\s*\n/)) {
    const ls = blk.split('\n').filter(Boolean), k = ls.findIndex(l => l.includes('-->')); if (k < 0) continue;
    const [a, b] = ls[k].split('-->'); cues.push({ text: ls.slice(k + 1).join(' '), start: ts(a), end: ts(b) });
  }
  if (!cues.length) return alert('SRT에서 자막을 찾지 못했습니다.');
  // 끝 시점이 다음 줄 시작과 같으면 "다음 줄까지"로 본다
  cues.forEach((c, i) => { if (cues[i + 1] && Math.abs(cues[i + 1].start - c.end) < .002) c.end = null; });
  S.cues = cues; S.rec = cues.length; sprites.clear(); $('#lyrics').value = cues.map(c => c.text).join('\n'); drawTable(); e.target.value = '';
};

/* ---------- 글꼴 ---------- */
async function readList(url) {
  try { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) return [];
    return (await r.text()).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => { const [file, name] = l.split('|').map(s => s.trim()); return { file, name: name || file }; });
  } catch { return []; }
}
let fontsLoading = null;
function loadAllFonts() {
  return fontsLoading ??= (async () => {
    for (const [i, f] of (await readList('fonts/list.txt')).entries()) {
      const family = 'lv' + i;
      try { const ff = new FontFace(family, `url("fonts/${encodeURI(f.file)}")`); await ff.load(); document.fonts.add(ff); S.fonts.push({ family, name: f.name }); for (const k of ['lyr', 'ttl']) if (S.wantFont?.[k] === f.name) S.L[k].font = family; } catch { console.warn('글꼴을 불러오지 못함:', f.file); }
      if (!S.L.lyr.font && S.fonts[0]) S.L.lyr.font = S.L.ttl.font = S.fonts[0].family;
      sprites.clear(); if (step === 3) buildPanel();
    }
  })();
}
async function addUserFont(file) {
  const family = 'user' + Date.now();
  try { const ff = new FontFace(family, await file.arrayBuffer()); await ff.load(); document.fonts.add(ff); } catch { return alert('이 글꼴 파일은 읽을 수 없습니다. ttf, otf, woff2 파일을 넣어 주세요.'); }
  S.fonts.push({ family, name: '내 글꼴: ' + file.name.replace(/\.[^.]+$/, '') }); S.L[S.sel].font = family; sprites.clear(); buildPanel();
}

/* ---------- 그리기: 글자와 프리셋에 색·테두리·그림자·빛 입히기 ---------- */
const sprites = new Map();
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; };
const mctx = mk(8, 8).getContext('2d');
const padOf = st => Math.ceil((st.oOn ? st.oW : 0) + (st.gOn ? st.gS * 2.5 : 0) + (st.sOn ? st.sD + st.sB * 2 : 0) + 4);
function finish(B, st) {     // 본체 그림 B 뒤에 빛과 그림자를 깔아 완성
  const C = mk(B.width, B.height), g = C.getContext('2d');
  if (st.gOn) { g.shadowColor = st.gC; g.shadowBlur = st.gS; g.drawImage(B, 0, 0); g.drawImage(B, 0, 0); }
  if (st.sOn) { g.shadowColor = st.sC; g.shadowBlur = st.sB; g.shadowOffsetX = g.shadowOffsetY = st.sD; g.drawImage(B, 0, 0); }
  g.shadowColor = 'transparent'; g.shadowBlur = g.shadowOffsetX = g.shadowOffsetY = 0; g.drawImage(B, 0, 0);
  return C;
}
const fontCss = (font, size) => `${size}px "${font}", "Noto Sans KR", "Malgun Gothic", sans-serif`;
function textSprite(text, font, size, st) {
  const key = [text, font, size, JSON.stringify(st)].join('\u0001');
  let s = sprites.get(key); if (s) return s;
  if (sprites.size > 400) sprites.clear();
  mctx.font = fontCss(font, size); const m = mctx.measureText(text || ' ');
  const asc = m.fontBoundingBoxAscent ?? size * .88, desc = m.fontBoundingBoxDescent ?? size * .24;
  const w = Math.ceil(m.width), h = Math.ceil(asc + desc), pad = padOf(st);
  const B = mk(w + pad * 2, h + pad * 2), g = B.getContext('2d'); g.font = fontCss(font, size);
  if (st.oOn) { g.lineJoin = 'round'; g.lineWidth = st.oW * 2; g.strokeStyle = st.oC; g.strokeText(text, pad, pad + asc); }
  g.fillStyle = st.fC; g.fillText(text, pad, pad + asc);
  s = { c: finish(B, st), pad, w, h }; sprites.set(key, s); return s;
}
function maskSprite(bmp, dw, dh, st) {   // 흰 모양(프리셋)에 색과 효과 입히기
  const pad = padOf(st), tint = col => { const t = mk(dw, dh), g = t.getContext('2d'); g.drawImage(bmp, 0, 0, dw, dh); g.globalCompositeOperation = 'source-in'; g.fillStyle = col; g.fillRect(0, 0, dw, dh); return t; };
  const B = mk(dw + pad * 2, dh + pad * 2), g = B.getContext('2d');
  if (st.oOn) { const o = tint(st.oC); for (let k = 0; k < 16; k++) g.drawImage(o, pad + Math.cos(k * Math.PI / 8) * st.oW, pad + Math.sin(k * Math.PI / 8) * st.oW); }
  g.drawImage(tint(st.fC), pad, pad);
  return { c: finish(B, st), pad, w: dw, h: dh };
}
const place = (L, w, h) => ({ x: L.ax === 0 ? L.mx : L.ax === 1 ? W - L.mx - w : (W - w) / 2, y: L.ay === 0 ? L.my : L.ay === 1 ? H - L.my - h : (H - h) / 2, w, h });
const alignX = (L, box, w) => box.x + (box.w - w) * (L.ta ?? L.ax);      // 정렬을 따로 안 정했으면 위치를 따른다

function eqFrame(t) { const { meta, frames } = S.eq; return frames[Math.min(frames.length - 1, Math.floor((t % meta.loopSeconds) / meta.loopSeconds * frames.length))]; }

/* ---------- 소리 분석: 순간마다 음역대별 크기를 재서 프리셋을 움직인다 ---------- */
const LV_FPS = 60, LV_NB = 24;
let lvJob = null;
function ensureLevels() {
  if (!S.audioFile) return Promise.resolve();
  if (lvJob?.file === S.audioFile) return lvJob.p;
  const file = S.audioFile, p = (async () => { try { const lv = await analyze(file); if (S.audioFile === file) S.lv = lv; } catch (e) { console.warn('소리를 분석하지 못함:', e); } })();
  lvJob = { file, p }; return p;
}
async function analyze(file) {
  const ab = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await file.arrayBuffer());
  const sr = ab.sampleRate, n = ab.length, x = new Float32Array(n);
  for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) x[i] += d[i]; }
  const N = 2048, hop = sr / LV_FPS, F = Math.ceil(n / hop), win = Float32Array.from({ length: N }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / N));
  const edge = Array.from({ length: LV_NB + 1 }, (_, b) => 50 * 200 ** (b / LV_NB) * N / sr);      // 50Hz~10kHz 를 같은 비율로 나눈 칸
  const rev = new Uint16Array(N), cs = new Float32Array(N / 2), sn = new Float32Array(N / 2);
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < 11; b++) r |= ((i >> b) & 1) << (10 - b); rev[i] = r; }
  for (let i = 0; i < N / 2; i++) { cs[i] = Math.cos(2 * Math.PI * i / N); sn[i] = -Math.sin(2 * Math.PI * i / N); }
  const v = new Float32Array(F * LV_NB), re = new Float32Array(N), im = new Float32Array(N);
  for (let f = 0; f < F; f++) {
    const s = Math.round(f * hop) - N / 2;
    for (let i = 0; i < N; i++) { const k = s + i; re[rev[i]] = k >= 0 && k < n ? x[k] * win[i] : 0; }
    im.fill(0);
    for (let len = 2; len <= N; len <<= 1) for (let i = 0, h = len >> 1, st = N / len; i < N; i += len) for (let j = 0; j < h; j++) {
      const wr = cs[j * st], wi = sn[j * st], a = i + j, b = a + h, tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
    for (let b = 0; b < LV_NB; b++) { const lo = Math.floor(edge[b]), hi = Math.max(lo + 1, Math.ceil(edge[b + 1])); let e = 0; for (let k = lo; k < hi; k++) e += re[k] * re[k] + im[k] * im[k]; v[f * LV_NB + b] = 10 * Math.log10(e / (hi - lo) + 1e-9); }
    if (f % 500 === 499) await new Promise(r => setTimeout(r));
  }
  // 칸마다 그 곡에서 큰 편인 값을 기준으로 0~1로 바꾸고, 빨리 오르고 천천히 내려오게 다듬는다
  const col = new Float32Array(F), ref = []; let top = -Infinity;
  for (let b = 0; b < LV_NB; b++) { for (let f = 0; f < F; f++) col[f] = v[f * LV_NB + b]; ref[b] = Float32Array.from(col).sort()[Math.floor(F * .97)]; top = Math.max(top, ref[b]); }
  for (let b = 0; b < LV_NB; b++) { const r = Math.max(ref[b], top - 45); let s = 0; for (let f = 0; f < F; f++) { const q = clamp((v[f * LV_NB + b] - r + 30) / 30, 0, 1) ** 1.4; s = q > s ? s + (q - s) * .7 : s * .9; v[f * LV_NB + b] = s; } }
  return { F, v };
}
function level(t, pos) {      // t초에 pos(0=저음 … 1=고음) 자리의 크기 0~1. 분석 전에는 가만히 있는다
  const lv = S.lv; if (!lv) return .6;
  const o = clamp(Math.round(t * LV_FPS), 0, lv.F - 1) * LV_NB, x = clamp(pos, 0, 1) * (LV_NB - 1), b = Math.floor(x), k = x - b;
  return lv.v[o + b] * (1 - k) + lv.v[o + Math.min(b + 1, LV_NB - 1)] * k;
}
function liveShape(m, t, dw, dh) {      // 프리셋 모양을 그 순간의 소리 크기에 맞춰 흰색으로 그린다
  const c = mk(dw, dh), g = c.getContext('2d'), I = m.items, n = I.length, mid = (n - 1) / 2; g.scale(dw / m.width, dw / m.width); g.fillStyle = g.strokeStyle = '#fff';
  const lv = i => level(t, m.map === 'left' ? i / (n - 1) : Math.abs(i - mid) / mid * .8 + (i > mid ? .04 : 0)), mul = i => .22 + 1.08 * lv(i);
  if (m.type === 'bars') I.forEach(([x, w, h, rx], i) => { const hh = Math.max(rx ? w : 4, h * mul(i)), y = m.bottom ? m.base - hh : m.cy - hh / 2; g.beginPath(); g.roundRect(x, y, w, hh, rx); g.fill(); });
  else if (m.type === 'stack') I.forEach(([cx, cnt], i) => { for (let half = Math.round((cnt >> 1) * mul(i)), j = -half; j <= half; j++) { g.beginPath(); if (m.dot) g.arc(cx, m.cy + j * m.pitch, m.w / 2, 0, 7); else g.rect(cx - m.w / 2, m.cy + j * m.pitch - m.h / 2, m.w, m.h); g.fill(); } });
  else if (m.type === 'diamond') I.forEach(([cx, hw, hh], i) => { const q = Math.max(hw, hh * mul(i)); g.beginPath(); g.moveTo(cx, m.cy - q); g.lineTo(cx + hw, m.cy); g.lineTo(cx, m.cy + q); g.lineTo(cx - hw, m.cy); g.fill(); });
  else if (m.type === 'line') {
    const P = I.map(([x, y], i) => [x, m.cy + (y - m.cy) * mul(i)]), at = i => P[clamp(i, 0, n - 1)];
    g.lineWidth = m.sw; g.lineJoin = 'round'; g.lineCap = m.smooth ? 'round' : 'butt'; g.beginPath(); g.moveTo(...P[0]);
    for (let i = 0; i < n - 1; i++) { if (!m.smooth) { g.lineTo(...P[i + 1]); continue; } const a = at(i - 1), b = P[i], c2 = P[i + 1], d = at(i + 2); g.bezierCurveTo(b[0] + (c2[0] - a[0]) / 6, b[1] + (c2[1] - a[1]) / 6, c2[0] - (d[0] - b[0]) / 6, c2[1] - (d[1] - b[1]) / 6, c2[0], c2[1]); }
    g.stroke();
  } else if (m.type === 'hatch') {
    // base는 기준선, [x, h, w, slant, dy]는 시작 x, 높이, 가로 폭, 높이당 오른쪽 이동, 기준선 오프셋.
    g.beginPath();
    I.forEach(([x, h, w, slant, dy], i) => {
      const y = m.base + dy, hh = h * mul(i), dx = hh * slant;
      g.moveTo(x, y);
      g.lineTo(x + dx * .19 - w * .48, y - hh * .19);
      g.lineTo(x + dx * .74 - w * .30, y - hh * .74);
      g.lineTo(x + dx, y - hh);
      g.lineTo(x + dx * .82 + w * .22, y - hh * .82);
      g.lineTo(x + dx * .28 + w * .52, y - hh * .28);
      g.closePath();
    });
    g.fill();
  } else if (m.type === 'meter') I.forEach((cx, i) => { const lit = .9 + lv(i) * (m.rows - .9); for (let j = 0; j < m.rows; j++) { g.globalAlpha = .2 + .8 * clamp(lit - j, 0, 1); g.beginPath(); g.arc(cx, m.base - j * m.pitch, m.r, 0, 7); g.fill(); } });
  return c;
}

// 한 장면 그리기. edit=true 이면 가사가 없는 순간에도 첫 줄을 보여 줘서 꾸미기 쉽게 한다(멈춰 있을 때만 그렇게 부른다)
function draw(g, t, edit) {
  const boxes = {};
  if (S.bg) g.drawImage(S.bg, 0, 0); else { g.fillStyle = '#1a1816'; g.fillRect(0, 0, W, H); }
  if (S.bgVid && S.vidImg) drawVidBg(g, S.vidImg);

  if (S.eq) {
    const L = S.L.eq, m = S.eq.meta, k = (H / 1080) / (m.scale || 1) * L.size;
    const dw = Math.round(m.width * k), dh = Math.round(m.height * k), b = place(L, dw, dh);
    if (m.kind === 'live') { const s = maskSprite(liveShape(m, t, dw, dh), dw, dh, L.st); g.drawImage(s.c, b.x - s.pad, b.y - s.pad); } else g.drawImage(eqFrame(t), b.x, b.y, dw, dh);
    boxes.eq = b;
  }

  const T = S.L.ttl;
  if (T.title || T.artist) {
    const a = T.title ? textSprite(T.title, T.font, T.size, T.st) : null, c = T.artist ? textSprite(T.artist, T.font, Math.round(T.size * .62), T.st) : null;
    const gap = a && c ? T.size * (T.lh ?? .12) : 0, b = place(T, Math.max(a?.w || 0, c?.w || 0), (a?.h || 0) + gap + (c?.h || 0));
    if (c) g.drawImage(c.c, alignX(T, b, c.w) - c.pad, b.y + (a?.h || 0) + gap - c.pad);      // 겹치면 제목이 위에 오도록 이름을 먼저 그린다
    if (a) g.drawImage(a.c, alignX(T, b, a.w) - a.pad, b.y - a.pad);
    boxes.ttl = b;
  }

  const lb = S.rendering ? blurLyrics(g, t) : drawLyrics(g, t, activeCue(t), edit); if (lb) boxes.lyr = lb;
  return boxes;
}

// 가사 그리기: 한 줄(지금), 두 줄(지금+다음), 세 줄(이전+지금+다음). 이어지는 줄로 바뀔 때의 전환은 L.anim
const linked = i => i >= 0 && !!S.cues[i]?.text && S.cues[i].start != null && !!S.cues[i + 1]?.text && S.cues[i + 1].start != null && !gapAfter(i);      // i 줄과 다음 줄이 빈 시간 없이 이어지는가
const ADUR = { fade: .3, cross: .3, float: .3, scroll: .18 };      // 전환에 걸리는 기본 시간(초). 사라지기는 사라졌다 나타나기까지 합친 시간
const adurOf = (L, an) => L.adur?.[an] ?? ADUR[an] ?? .3;
const animOf = L => { const a = L.anim ?? (L.mode === 3 ? 'scroll' : 'fade'); return a === 'scroll' && L.mode === 1 ? 'fade' : a; };
let lyrWk = '', lyrWv = 0;
function lyrW(L) {      // 가사 상자 폭은 곡 전체 가사 중 가장 긴 줄에 맞춰 고정한다(정렬·전환 중에 상자가 흔들리지 않게)
  const key = [L.font, L.size, JSON.stringify(L.st), ...S.cues.map(c => c.text)].join('\u0001');
  if (key !== lyrWk) { lyrWk = key; lyrWv = Math.max(1, ...S.cues.filter(c => c.text).map(c => textSprite(c.text, L.font, L.size, L.st).w)); }
  return lyrWv;
}
let lyrMoving = false, blurC = null;
function blurLyrics(g, t) {      // 영상 만들 때만: 줄이 움직이는 동안은 한 장면 시간(1/30초) 안의 여러 순간을 겹쳐 그려 움직임을 부드럽게(모션 블러)
  lyrMoving = false; const b = drawLyrics(null, t, activeCue(t), false);
  if (!lyrMoving) return drawLyrics(g, t, activeCue(t), false);
  const N = 12, SH = .75;      // 겹쳐 그릴 순간 수, 한 장면 시간 중 겹치는 비율
  if (blurC?.[0].width !== W || blurC[0].height !== H) blurC = [mk(W, H), mk(W, H)];
  const [acc, one] = blurC, ag = acc.getContext('2d'), og = one.getContext('2d'); ag.clearRect(0, 0, W, H); ag.globalCompositeOperation = 'lighter'; ag.globalAlpha = 1 / N;
  for (let k = 0; k < N; k++) { const ts = t + ((k + .5) / N - .5) * SH / FPS; og.clearRect(0, 0, W, H); drawLyrics(og, ts, activeCue(ts), false); ag.drawImage(one, 0, 0); }      // 'lighter' 로 더하면 정확한 평균이 된다
  ag.globalCompositeOperation = 'source-over'; ag.globalAlpha = 1; g.drawImage(acc, 0, 0); return b;
}
function drawLyrics(g, t, i, edit) {
  const L = S.L.lyr, an = animOf(L), m = L.mode || 1; let alpha = 1, p = 0;
  if (i >= 0) {
    const c = S.cues[i], fin = clamp((t - c.start) / .15, 0, 1), fout = clamp((endOf(i) - t) / .15, 0, 1), hf = adurOf(L, 'fade') / 2;
    if (an === 'fade') alpha = clamp((t - c.start) / hf, 0, 1) * clamp((endOf(i) - t) / hf, 0, 1);                       // 줄이 바뀔 때마다 잠깐 사라졌다 나타남
    else if (an !== 'none') {                                    // 이어지는 줄이 없을 때만 나타나기·사라지기
      if (!linked(i - 1)) alpha *= fin;
      if (linked(i)) { const s1 = S.cues[i + 1].start, D = Math.min(adurOf(L, an), (s1 - c.start) / 2); p = clamp((t - (s1 - D)) / D, 0, 1); p = 1 - (1 - p) ** 3; lyrMoving = p > 0 && p < 1; }      // 다음 줄 시작 시점에 전환이 끝난다
      else alpha *= fout;
    }
  } else if (edit) i = S.cues.findIndex(c => c.text);
  if (i < 0 || !S.cues[i].text) return null;
  const k = .72, hM = textSprite('가', L.font, L.size, L.st).h, hS = hM * k, gap = L.size * (L.lh ?? .16);
  // 자리마다 윗선·배율·투명도. c0 이 지금 줄 자리, 양 끝은 위로 사라지거나 아래에서 나타나는 자리
  const lay = m === 3 ? { top: [-gap - hS, 0, hS + gap, hS + gap + hM + gap, 2 * hS + 3 * gap + hM], scl: [k, k, 1, k, k], alp: [0, .45, 1, .45, 0], c0: 2, hgt: 2 * hS + 2 * gap + hM, ds: [-1, 0, 1, 2] }
    : m === 2 ? { top: [-gap - hM, 0, hM + gap, hM + 2 * gap + hS], scl: [1, 1, k, k], alp: [0, 1, .45, 0], c0: 1, hgt: hM + gap + hS, ds: [0, 1, 2] }
    : { top: [-gap - hM, 0, hM + gap], scl: [1, 1, 1], alp: [0, 1, 0], c0: 1, hgt: hM, ds: [0, 1] };
  const lerp = (arr, x) => { const a = Math.floor(x), f = x - a, n = arr.length - 1; return arr[clamp(a, 0, n)] * (1 - f) + arr[clamp(a + 1, 0, n)] * f; };
  const state = (ci, shift) => {      // ci 줄을 지금 줄로 둔 모습. shift 만큼 위로 밀린 상태
    const show = d => d === 0 || (d === -1 ? linked(ci - 1) : d === 1 ? linked(ci) : linked(ci) && linked(ci + 1));
    return lay.ds.filter(d => show(d) && S.cues[ci + d]?.text).map(d => { const x = lay.c0 + d - shift, s = lerp(lay.scl, x);
      const a = s === k ? textSprite(S.cues[ci + d].text, L.font, Math.round(L.size * k), L.st) : textSprite(S.cues[ci + d].text, L.font, L.size, L.st), r = s === k ? 1 : s;      // 작은 줄은 작은 글자로 따로 그려 테두리 굵기를 지금과 같게
      return { a, r, x, y: lerp(lay.top, x), al: lerp(lay.alp, x) }; });
  };
  let parts;
  if (an === 'scroll') parts = [{ L: state(i, p), dy: 0, al: 1 }];
  else if ((an === 'cross' || an === 'float') && p > 0) { const f = an === 'float' ? hM * .3 : 0; parts = [{ L: state(i, 0), dy: -f * p, al: 1 - p }, { L: state(i + 1, 0), dy: f * (1 - p), al: p }]; }
  else parts = [{ L: state(i, 0), dy: 0, al: 1 }];
  const b = place(L, lyrW(L), lay.hgt); if (!g) return b;
  for (const P of parts) {
    P.L.sort((u, v) => Math.abs(v.x - lay.c0) - Math.abs(u.x - lay.c0));      // 지금 줄 자리에 가까운 줄을 나중에(위에) 그린다
    for (const o of P.L) { const r = o.r; g.globalAlpha = alpha * P.al * o.al; g.drawImage(o.a.c, alignX(L, b, o.a.w * r) - o.a.pad * r, b.y + o.y + P.dy - o.a.pad * r, o.a.c.width * r, o.a.c.height * r); }
  }
  g.globalAlpha = 1; return b;
}

/* ---------- 색 고르기 창: 기본 색, 배경 그림에서 뽑은 색, RGB 숫자 ---------- */
const BASIC = [['검정', '#000000'], ['흰색', '#ffffff'], ['빨강', '#ff0000'], ['파랑', '#0000ff'], ['노랑', '#ffff00'], ['초록', '#00b050']];
const hex = (r, g, b) => '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
const rgbOf = h => /^#[0-9a-f]{6}$/i.test(h || '') ? [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) : [0, 0, 0];
let palFor = null, pal = [];
function bgPalette() {       // 배경 그림에서 서로 다른 대표 색 여섯 개(넓게 쓰인 색과 눈에 띄는 색을 섞어, 밝은 순)
  const bmp = S.bgSrc || S.bgImg; if (!bmp) return []; if (palFor === bmp) return pal;
  const n = 72, c = mk(n, n), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data, bins = new Map();
  for (let i = 0; i < d.length; i += 4) { const k = (d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4, b = bins.get(k) || [0, 0, 0, 0]; b[0] += d[i]; b[1] += d[i + 1]; b[2] += d[i + 2]; b[3]++; bins.set(k, b); }
  const cand = [...bins.values()].filter(x => x[3] >= 3).map(([r, g2, b, m]) => { const v = [r / m, g2 / m, b / m], mx = Math.max(...v), mn = Math.min(...v); return { v, m, sat: mx ? (mx - mn) / mx : 0 }; });
  const out = [], take = (list, n, far) => { for (const q of list) { if (out.length >= n) break; if (out.every(o => Math.hypot(o[0] - q.v[0], o[1] - q.v[1], o[2] - q.v[2]) > far)) out.push(q.v); } };
  const byArea = [...cand].sort((a, b) => b.m - a.m), byAccent = [...cand].sort((a, b) => b.sat * b.sat * Math.sqrt(b.m) - a.sat * a.sat * Math.sqrt(a.m));
  take(byArea, 3, 90); take(byAccent, 6, 80);       // 넓게 쓰인 색 셋, 그다음 눈에 띄는 색으로 채운다
  for (let far = 60; out.length < 6 && far >= 20; far -= 20) take(byArea, 6, far);
  const lum = v => .299 * v[0] + .587 * v[1] + .114 * v[2];
  palFor = bmp; return pal = out.sort((a, b) => lum(b) - lum(a)).map(v => hex(...v));
}
function colorBtn(get, set) {
  const sw = el('button', { className: 'sw', title: '색 고르기' }); sw.style.background = get();
  sw.onclick = () => {
    let [r, g, b] = rgbOf(get());
    const back = el('div', { className: 'cpback' }), box = el('div', { className: 'cp' }), prev = el('span', { className: 'cpprev' }), code = el('span', { className: 'hint' }), ins = [];
    const apply = () => { const h = hex(r, g, b); set(h); sw.style.background = prev.style.background = h; code.textContent = h.toUpperCase(); [r, g, b].forEach((v, i) => { ins[i][0].value = ins[i][1].value = v; }); };
    const put = h => { [r, g, b] = rgbOf(h); apply(); };
    const line = list => el('div', { className: 'cpsw' }, ...list.map(([name, h]) => { const s = el('button', { title: name, onclick: () => put(h) }); s.style.background = h; return s; }));
    const chan = (name, i) => { const ra = el('input', { type: 'range', min: 0, max: 255, step: 1 }), nu = el('input', { type: 'number', min: 0, max: 255, step: 1 }); ins[i] = [ra, nu];
      const on = src => () => { if (src.value === '') return; const v = clamp(Math.round(+src.value) || 0, 0, 255); if (i === 0) r = v; else if (i === 1) g = v; else b = v; apply(); if (src === nu) nu.value = src.value; };
      ra.oninput = on(ra); nu.oninput = on(nu); return el('div', { className: 'row' }, el('label', { textContent: name }), ra, nu); };
    const native = el('input', { type: 'color', hidden: true }); native.oninput = () => put(native.value);
    const p = bgPalette();
    box.append(line(BASIC), ...(p.length ? [line(p.map(h => ['배경 그림의 색', h]))] : [el('p', { className: 'hint', textContent: '배경 이미지를 넣으면 그림에서 뽑은 색이 여기에 나옵니다.' })]),
      chan('R', 0), chan('G', 1), chan('B', 2),
      el('div', { className: 'row' }, prev, code, el('button', { className: 'mini wide', textContent: '기기 색상표', onclick: () => { native.value = hex(r, g, b); native.click(); } }), el('button', { className: 'btn', textContent: '닫기', onclick: () => back.remove() }), native));
    back.append(box); back.onclick = e => { if (e.target === back) back.remove(); }; document.body.append(back); apply();
  };
  return sw;
}

/* ---------- 구간 자르기와 화면전환 ---------- */
const span = () => S.crop.on ? { a: S.crop.a, b: Math.max(S.crop.a + .5, Math.min(S.crop.b, S.dur || S.crop.b)) } : { a: 0, b: S.dur || 0 };
const ease = p => p * p * (3 - 2 * p), cosw = p => .5 - .5 * Math.cos(Math.PI * p);
const gain = (tv, dur) => cosw(S.fx.inDur > 0 ? clamp(tv / S.fx.inDur, 0, 1) : 1) * cosw(S.fx.outDur > 0 ? clamp((dur - tv) / S.fx.outDur, 0, 1) : 1);
// src 장면을 e(0=안 보임, 1=다 보임)만큼 드러내 g에 그린다. closing 은 끝 전환
function applyFx(g, src, type, e, dir, closing) {
  g.save(); g.fillStyle = type === 'white' ? '#fff' : '#000'; g.fillRect(0, 0, W, H);
  if (type === 'black' || type === 'white') { g.globalAlpha = e; g.drawImage(src, 0, 0); }
  else if (type === 'blur') { const s = 1 + .08 * (1 - e); g.globalAlpha = Math.min(1, e * 1.6); g.filter = `blur(${((1 - e) * 48).toFixed(1)}px)`; g.drawImage(src, (W - W * s) / 2, (H - H * s) / 2, W * s, H * s); }
  else if (type === 'zoom') { const s = 1 + .14 * (1 - e); g.globalAlpha = e; g.drawImage(src, (W - W * s) / 2, (H - H * s) / 2, W * s, H * s); }
  else {      // 닦아내기와 원형: 가장자리가 부드러운 가림막으로 보일 부분만 남긴다
    const m = scratch[1], mg = m.getContext('2d'); mg.globalCompositeOperation = 'copy'; mg.drawImage(src, 0, 0); mg.globalCompositeOperation = 'destination-in';
    let grad;
    if (type === 'iris') { const R = Math.hypot(W, H) / 2 * 1.1, r = e * R; grad = mg.createRadialGradient(W / 2, H / 2, Math.max(0, r - R * .09), W / 2, H / 2, r + .01); }
    else {
      const horiz = dir === 'lr' || dir === 'rl', rev = dir === 'rl' || dir === 'bt', Lg = horiz ? W : H, F = Lg * .12;
      const o = closing ? (1 - e) * (Lg + F) : e * (Lg + F) - F, t = closing ? (1 - e) * (Lg + F) - F : e * (Lg + F), X = u => rev ? Lg - u : u;
      grad = horiz ? mg.createLinearGradient(X(o), 0, X(t), 0) : mg.createLinearGradient(0, X(o), 0, X(t));
    }
    grad.addColorStop(0, '#000'); grad.addColorStop(1, 'rgba(0,0,0,0)'); mg.fillStyle = grad; mg.fillRect(0, 0, W, H); mg.globalCompositeOperation = 'source-over';
    g.drawImage(m, 0, 0);
  }
  g.restore();
}
function frame(g, tv, dur) {      // 완성 영상의 tv초 장면(구간과 전환 반영)
  const f = S.fx, { a } = span();
  const pi = f.inType !== 'none' && f.inDur > 0 ? clamp(tv / f.inDur, 0, 1) : 1, po = f.outType !== 'none' && f.outDur > 0 ? clamp((dur - tv) / f.outDur, 0, 1) : 1;
  if (pi >= 1 && po >= 1) return draw(g, a + tv, false);
  draw(scratch[0].getContext('2d'), a + tv, false);
  if (pi < 1) applyFx(g, scratch[0], f.inType, ease(pi), f.inDir, false); else applyFx(g, scratch[0], f.outType, ease(po), f.outDir, true);
}
function fadePcm(u8, w, off, total, fi, fo) {     // 전환 구간의 소리 크기만 서서히 조절한다(그 밖은 원본 그대로)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), bps = w.bits / 8, n = u8.byteLength / w.bpf;
  for (let i = 0; i < n; i++) {
    const k = off + i, pi = fi ? Math.min(1, k / fi) : 1, po = fo ? Math.min(1, (total - 1 - k) / fo) : 1; if (pi >= 1 && po >= 1) continue;
    const gn = cosw(pi) * cosw(po);
    for (let c = 0; c < w.ch; c++) {
      const p = i * w.bpf + c * bps;
      if (w.tag === 3) bps === 4 ? dv.setFloat32(p, dv.getFloat32(p, true) * gn, true) : dv.setFloat64(p, dv.getFloat64(p, true) * gn, true);
      else if (bps === 1) dv.setUint8(p, Math.round((dv.getUint8(p) - 128) * gn) + 128);
      else if (bps === 2) dv.setInt16(p, Math.round(dv.getInt16(p, true) * gn), true);
      else if (bps === 3) { const v = Math.round((dv.getUint8(p) | dv.getUint8(p + 1) << 8 | dv.getInt8(p + 2) << 16) * gn); dv.setUint8(p, v & 255); dv.setUint8(p + 1, v >> 8 & 255); dv.setUint8(p + 2, v >> 16 & 255); }
      else dv.setInt32(p, Math.round(dv.getInt32(p, true) * gn), true);
    }
  }
  return u8;
}

/* ---------- 3. 꾸미기와 배치 ---------- */
const cv = $('#cv'), cg = cv.getContext('2d'), stage = $('#stage'), selbox = $('#selbox'), pv = $('#pv'), pg = pv.getContext('2d');
let scratch = [mk(W, H), mk(W, H)];
function rebuildBg() {       // 배경 다시 그리기. zoom 1 = 화면을 꽉 채우는 크기, dx·dy = 가운데에서 벗어난 픽셀
  const bmp = S.bgImg; if (!bmp) { S.bg = null; return; }
  const T = S.bgT, k = Math.max(W / bmp.width, H / bmp.height) * T.zoom, dw = bmp.width * k, dh = bmp.height * k;
  const c = mk(W, H), g = c.getContext('2d'); g.fillStyle = S.bgFillMode === 'blur' ? '#000' : S.bgFill; g.fillRect(0, 0, W, H);
  if (S.bgFillMode === 'blur') {      // 같은 그림을 화면보다 조금 크게 키워 흐리게 깔고 살짝 어둡게 한다
    const kc = Math.max(W / bmp.width, H / bmp.height) * 1.18, cw = bmp.width * kc, ch = bmp.height * kc;
    g.filter = 'blur(48px)'; g.drawImage(bmp, (W - cw) / 2, (H - ch) / 2, cw, ch); g.filter = 'none'; g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(0, 0, W, H);
  }
  g.imageSmoothingQuality = 'high'; g.drawImage(bmp, (W - dw) / 2 + T.dx, (H - dh) / 2 + T.dy, dw, dh); S.bg = c;
}
function nudgeBg(dx, dy) { if (!S.bgImg) return; S.bgT.dx = Math.round(S.bgT.dx) + dx; S.bgT.dy = Math.round(S.bgT.dy) + dy; rebuildBg(); if ($('#bgX')) { $('#bgX').value = S.bgT.dx; $('#bgY').value = S.bgT.dy; } }
function fitStage() {      // 좁은 화면에서는 미리보기가 위에 붙어 있으므로 아래 조절 칸이 보이도록 높이를 덜 쓴다
  const narrow = matchMedia('(max-width:900px)').matches; stage.style.width = `min(100%, calc(${narrow ? 45 : 72}vh * ${W} / ${H}))`; $('#pvwrap').style.width = `min(100%, calc(${narrow ? 45 : 56}vh * ${W} / ${H}))`;
}
function setRatio(name) {
  const r = RATIOS.find(x => x[0] === name); S.ratio = name; W = r[1]; H = r[2];
  for (const c of [cv, pv]) { c.width = W; c.height = H; } scratch = [mk(W, H), mk(W, H)]; rebuildBg(); fitStage();
}
$('#fBg').onchange = async e => {
  const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return;
  if (fs.some(f => f.type.startsWith('video/'))) return loadBgVideos(fs);
  stopVids(); S.bgVid = null;
  const f = fs[0];
  S.bgImg = S.bgSrc = await createImageBitmap(f); S.bgUp = 1; S.bgFile = f.name; S.bgT = { zoom: 1, dx: 0, dy: 0 }; rebuildBg(); try { localStorage.removeItem(UP_FAIL); } catch {}
  $('#bgName').textContent = `${f.name} (${S.bgImg.width}x${S.bgImg.height})`; if (S.sel === 'bg') buildPanel();
};

/* ---------- 배경 영상: 10초 이하 루프 영상 1~2개를 이어 붙여 반복. 노래 0초 = 영상 0초 ---------- */
const VID_MAX = 10;
async function loadBgVideos(fs) {
  if (fs.length > 2 || fs.some(f => !f.type.startsWith('video/'))) return alert('배경 영상은 한 번에 1~2개만, 그림과 섞지 않고 넣어 주세요.');
  const clips = [];
  for (const file of fs) {
    const v = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', src: URL.createObjectURL(file) });
    try { await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(); }); } catch { return alert(`${file.name}: 이 브라우저에서 읽을 수 없는 영상입니다.`); }
    if (fs.length > 1 && !(v.duration <= VID_MAX + .05)) return alert(`${file.name}: ${v.duration.toFixed(1)}초입니다. 두 개를 이어 붙이는 루프 영상은 각각 ${VID_MAX}초 이하만 됩니다. 긴 영상은 하나만 넣어 주세요.`);
    clips.push({ file, el: v, dur: v.duration, w: v.videoWidth, h: v.videoHeight });
  }
  let still;      // 첫 영상의 첫 장면: 위치 맞추기와 흐린 채우기에 쓴다. 이게 준비된 뒤에야 배경을 바꾼다(실패하면 이전 배경 그대로)
  try { still = await firstFrame(clips[0]); } catch (err) { console.error(err); clips.forEach(c => URL.revokeObjectURL(c.el.src)); return alert(`영상의 첫 장면을 읽지 못했습니다: ${err.message || err}`); }
  stopVids(); S.bgVid = { clips, total: clips.reduce((s, c) => s + c.dur, 0), once: clips.length === 1 && clips[0].dur > VID_MAX + .05, start: 0, audio: 'wav' }; S.vidImg = null;      // once: 긴 영상은 반복하지 않고 한 번만, start: 노래 몇 초에 영상 0초가 오는지
  S.bgImg = S.bgSrc = still; S.bgUp = 1; S.bgFile = clips[0].file.name; S.bgT = { zoom: 1, dx: 0, dy: 0 }; rebuildBg();
  $('#bgName').textContent = clips.map(c => `${c.file.name} (${c.w}x${c.h}, ${c.dur.toFixed(1)}초)`).join(' + '); if (S.sel === 'bg') buildPanel();
}
async function firstFrame(c) {      // 영상 첫 장면을 그림으로. 재생기에서 바로 못 얻으면(일부 폰) 영상을 직접 풀어서 얻는다
  const v = c.el, w = v.videoWidth, hh = v.videoHeight;
  try {
    await Promise.race([new Promise(r => { v.requestVideoFrameCallback?.(r); v.onseeked = r; v.currentTime = .001; }), new Promise(r => setTimeout(r, 2000))]);
    const cv = mk(w, hh), g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0, w, hh);
    const px = g.getImageData(0, 0, w, hh).data; let lit = false; for (let i = 3; i < px.length; i += 4 * 997) if (px[i] && (px[i - 1] | px[i - 2] | px[i - 3])) { lit = true; break; }
    if (lit) return await createImageBitmap(cv);
  } catch (err) { console.warn('재생기에서 첫 장면 실패:', err); }
  const inp = new MB.Input({ source: new MB.BlobSource(c.file), formats: MB.ALL_FORMATS }), tr = await inp.getPrimaryVideoTrack();
  if (!tr || !(await tr.canDecode())) throw new Error('이 브라우저에서 풀 수 없는 영상입니다');
  const wc = await new MB.CanvasSink(tr).getCanvas(await tr.getFirstTimestamp()); if (!wc) throw new Error('첫 장면이 없습니다');
  const bmp = await createImageBitmap(wc.canvas); inp.dispose?.(); return bmp;
}
function stopVids() { vidHold = null; S.bgVid?.clips.forEach(c => { c.el.pause(); URL.revokeObjectURL(c.el.src); }); }
const clipAt = t => { const V = S.bgVid; if (V.once) return [0, clamp(t - V.start, 0, V.clips[0].dur - .02)];      // 긴 영상: 시작 전엔 첫 장면, 끝난 뒤엔 마지막 장면에서 멈춤
  let x = ((t % V.total) + V.total) % V.total; return x < V.clips[0].dur || V.clips.length < 2 ? [0, Math.min(x, V.clips[0].dur)] : [1, x - V.clips[0].dur]; };
function drawVidBg(g, img) {      // 그림 배경과 같은 자리·크기에 그린다. 두 번째 영상의 비율이 다르면 그 자리에 맞춰 가장자리를 잘라 채운다
  const T = S.bgT, b0 = S.bgImg, k = Math.max(W / b0.width, H / b0.height) * T.zoom, dw = b0.width * k, dh = b0.height * k, x = (W - dw) / 2 + T.dx, y = (H - dh) / 2 + T.dy;
  const sw = img.videoWidth || img.width, sh = img.videoHeight || img.height; if (!sw || !sh) return;
  let cw = sw, ch = sh; if (sw / sh > dw / dh) cw = sh * dw / dh; else ch = sw * dh / dw;
  g.imageSmoothingQuality = 'high'; g.drawImage(img, (sw - cw) / 2, (sh - ch) / 2, cw, ch, x, y, dw, dh);
}
let vidHold = null;
function vidFrame(v) {      // 재생기가 장면을 옮기는(탐색 중인) 동안은 장면이 비어 첫 장면(밑그림)이 비친다. 마지막으로 보인 장면을 붙잡아 대신 쓴다
  if (v.readyState >= 2 && !v.seeking) { const w = v.videoWidth, h = v.videoHeight; if (vidHold?.width !== w || vidHold.height !== h) vidHold = mk(w, h); vidHold.getContext('2d').drawImage(v, 0, 0); return v; }
  return vidHold;
}
function syncVid(t, playing) {      // 미리보기: 노래 시각에 맞는 영상을 맞는 자리에서 재생
  const [k, loc] = clipAt(t), V = S.bgVid;
  V.clips.forEach((c, j) => { if (j !== k && !c.el.paused) c.el.pause(); });
  const v = V.clips[k].el;
  if (V.once) { const run = playing && t - V.start >= 0 && t - V.start < v.duration - .05; if (run) { if (v.paused) { v.currentTime = loc; v.play().catch(() => {}); } else if (Math.abs(v.currentTime - loc) > .25) v.currentTime = loc; } else { if (!v.paused) v.pause(); if (!v.seeking && Math.abs(v.currentTime - loc) > .04) v.currentTime = loc; } return vidFrame(v); }
  if (playing) { if (v.paused || v.ended) { v.currentTime = loc; v.play().catch(() => {}); } else if (Math.abs(v.currentTime - loc) > .25) v.currentTime = loc; }
  else { if (!v.paused) v.pause(); if (!v.seeking && Math.abs(v.currentTime - loc) > .04) v.currentTime = loc; }
  return vidFrame(v);
}
async function vidReader(clips) {      // 영상 만들기: 장면을 순서대로 풀어서 정확한 시각의 장면을 꺼낸다
  const tr = await Promise.all(clips.map(async c => {
    const inp = new MB.Input({ source: new MB.BlobSource(c.file), formats: MB.ALL_FORMATS }), v = await inp.getPrimaryVideoTrack();
    if (!v || !(await v.canDecode())) throw new Error(`배경 영상(${c.file.name})을 이 브라우저에서 풀 수 없습니다`);
    return { inp, sink: new MB.CanvasSink(v, { poolSize: 4 }), t0: await v.getFirstTimestamp() };
  }));
  let run = null;
  return {
    async at(t) {
      const [k, loc] = clipAt(t), T = tr[k], x = T.t0 + loc;
      if (!run || run.k !== k || loc < run.loc) {
        await run?.it.return?.(); const it = T.sink.canvases(x)[Symbol.asyncIterator]();
        run = { k, it, cur: (await it.next()).value }; run.nx = (await it.next()).value;
      }
      run.loc = loc;
      while (run.nx && run.nx.timestamp <= x + 1e-4) { run.cur = run.nx; run.nx = (await run.it.next()).value; }
      return run.cur?.canvas || null;
    },
    async close() { try { await run?.it.return?.(); } catch {} tr.forEach(o => o.inp.dispose?.()); },
  };
}

async function unzip(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), out = new Map(); let p = buf.byteLength - 22;
  while (p >= 0 && dv.getUint32(p, true) !== 0x06054b50) p--;
  if (p < 0) throw new Error('zip 파일이 아닙니다');
  let n = dv.getUint16(p + 10, true), q = dv.getUint32(p + 16, true);
  while (n--) {
    const method = dv.getUint16(q + 10, true), size = dv.getUint32(q + 20, true), nl = dv.getUint16(q + 28, true), xl = dv.getUint16(q + 30, true), cl = dv.getUint16(q + 32, true), lo = dv.getUint32(q + 42, true);
    const name = new TextDecoder().decode(u8.subarray(q + 46, q + 46 + nl)), ds = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
    let data = u8.subarray(ds, ds + size);
    if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else if (method !== 0) throw new Error('지원하지 않는 압축 방식입니다');
    out.set(name.split('/').pop(), data); q += 46 + nl + xl + cl;
  }
  return out;
}
async function loadEq(buf, label) {
  try {
    const files = await unzip(buf); if (!files.has('meta.json')) throw new Error('이퀄라이저 파일이 아닙니다(meta.json 없음)');
    const meta = JSON.parse(new TextDecoder().decode(files.get('meta.json')));
    const names = [...files.keys()].filter(n => /\.(webp|png)$/i.test(n)).sort();
    const frames = await Promise.all(names.map(n => createImageBitmap(new Blob([files.get(n)], { type: n.endsWith('png') ? 'image/png' : 'image/webp' }))));
    if (!frames.length) throw new Error('그림이 들어 있지 않습니다');
    S.eq = { meta, frames, label }; S.sel = 'eq'; buildPanel();
  } catch (err) { alert('이퀄라이저를 불러오지 못했습니다: ' + err.message); }
}
$('#fEq').onchange = async e => { const f = e.target.files[0]; if (f) { $('#eqPreset').value = ''; S.eqFile = ''; await loadEq(await f.arrayBuffer(), f.name); } };
const presetsReady = readList('eq/list.txt').then(list => { for (const p of list) $('#eqPreset').append(el('option', { value: p.file, textContent: p.name })); });
$('#eqPreset').onchange = async e => {
  S.eqFile = e.target.value;
  if (!e.target.value) { S.eq = null; return buildPanel(); }
  const r = await fetch('eq/' + encodeURI(e.target.value)); if (!r.ok) return alert('프리셋 파일을 찾지 못했습니다.');
  $('#fEq').value = ''; S.eq = { meta: await r.json(), frames: [], label: e.target.selectedOptions[0].textContent }; S.sel = 'eq'; ensureLevels(); buildPanel();
};


// 오른쪽 조절판을 현재 고른 층(가사/이퀄라이저/제목)에 맞춰 다시 만든다
let fxSel = 'o';      // 색과 효과에서 조절바가 맡고 있는 효과
function buildPanel() {
  $$('.ltab').forEach(b => b.classList.toggle('on', b.dataset.l === S.sel));
  const P = $('#panel'), L = S.L[S.sel]; P.replaceChildren();
  const row = (label, ...kids) => el('div', { className: 'row' }, el('label', { textContent: label }), ...kids);
  const num = (obj, key, min, max, stepv = 1, after) => { const i = el('input', { type: 'number', value: obj[key], min, max, step: stepv }); i.oninput = () => { if (i.value !== '') { obj[key] = clamp(+i.value, min, max); after?.(); } }; return i; };
  const range = (obj, key, min, max, stepv = 1) => { const i = el('input', { type: 'range', min, max, step: stepv }); i.value = obj[key]; i.oninput = () => obj[key] = +i.value; return i; };
  const color = (obj, key) => colorBtn(() => obj[key], v => obj[key] = v);
  const check = (obj, key, label) => { const i = el('input', { type: 'checkbox', checked: obj[key] }); i.onchange = () => obj[key] = i.checked; return el('label', { className: 'chk' }, i, label); };
  const head = t => el('h4', { textContent: t });

  if (S.sel === 'bg') {
    const rb = el('div', { className: 'ratios' });
    for (const [name] of RATIOS) { const b = el('button', { className: 'seg' + (S.ratio === name ? ' on' : ''), textContent: name }); b.onclick = () => { setRatio(name); buildPanel(); }; rb.append(b); }
    P.append(head('화면 비율'), rb); rb.scrollLeft = rb.querySelector('.on').offsetLeft - 8;      // 좁은 화면에서는 한 줄을 좌우로 민다: 고른 비율이 보이게
    P.append(el('p', { className: 'hint', textContent: `지금 ${W}x${H}. 짧은 변이 1440이 되도록 맞춥니다.` }), head('배경 이미지'));
    if (!S.bgImg) { P.append(el('p', { className: 'hint', textContent: '화면 아래에서 배경 이미지를 넣으세요.' })); return; }
    if (S.bgVid?.once) {      // 긴 영상: 노래와 시작 맞추기, 담을 소리 고르기
      const V = S.bgVid, inp = el('input', { className: 't', value: V.start.toFixed(2) }), set = v => { V.start = Math.round(v * 100) / 100; inp.value = V.start.toFixed(2); };
      inp.onchange = () => { const v = parseFloat(inp.value); set(isFinite(v) ? v : V.start); };
      const nb = d => el('button', { className: 'mini', textContent: (d > 0 ? '+' : '') + d, onclick: () => set(V.start + d) });
      P.append(head('배경 영상'), row('영상 시작', nb(-.1), nb(-.01), inp, nb(.01), nb(.1)), el('p', { className: 'hint', textContent: '노래 몇 초에 영상 0초가 오는지(초). 영상 속 노래가 늦게 시작하면 음수로 당깁니다.' }),
        row('담을 소리', ...[['wav', '음원(WAV)'], ['video', '영상 소리']].map(([v, t]) => { const b = el('button', { className: 'seg' + (V.audio === v ? ' on' : ''), textContent: t }); b.onclick = () => { V.audio = v; buildPanel(); }; return b; })));
      if (V.audio === 'video') P.append(el('p', { className: 'hint', textContent: '미리보기 소리는 음원으로 나오고, 완성 영상에는 영상 소리가 시작 맞춤대로 담깁니다.' }));
    }
    const T = S.bgT, bmp = S.bgImg, cover = Math.max(W / bmp.width, H / bmp.height);
    const fits = [['가로 맞춤', W / bmp.width / cover], ['세로 맞춤', H / bmp.height / cover], ['원본 크기', 1 / cover / (S.bgUp || 1)]];
    const z = el('input', { type: 'range', min: .1, max: 5, step: .001, value: T.zoom }), zp = el('input', { type: 'number', min: 10, max: 500, step: 1, value: Math.round(T.zoom * 100) }), zn = el('span', { className: 'hint' });
    const label = () => { const f = fits.find(f => Math.abs(f[1] - T.zoom) < 1e-6); zn.textContent = f ? f[0] + '에 붙음' : ''; };
    z.oninput = () => { let v = +z.value; const f = fits.find(f => Math.abs(f[1] - v) < .025 * f[1] + .004); if (f) v = f[1]; T.zoom = v; zp.value = Math.round(v * 100); label(); rebuildBg(); };
    zp.oninput = () => { if (zp.value === '') return; T.zoom = clamp(+zp.value / 100, .1, 5); z.value = T.zoom; label(); rebuildBg(); };
    label();
    const pos = (id, key) => { const i = el('input', { type: 'number', id, step: 1, value: Math.round(T[key]) }); i.oninput = () => { T[key] = +i.value || 0; rebuildBg(); }; return i; };
    const ar = (icon, dx, dy, title) => el('button', { className: 'mini', innerHTML: ICON[icon], title, onclick: () => nudgeBg(dx, dy) });
    const fill = colorBtn(() => S.bgFill, v => { S.bgFill = v; rebuildBg(); });
    P.append(row('크기', z, zp, el('span', { className: 'hint', textContent: '%' })),
      row('', ...fits.slice(0, 2).map(f => el('button', { className: 'mini wide', textContent: f[0], onclick: () => { T.zoom = f[1]; rebuildBg(); buildPanel(); } })), zn),
      el('p', { className: 'hint', textContent: '100%는 화면을 꽉 채우는 크기입니다. 막대를 움직이면 가로 맞춤, 세로 맞춤, 원본 크기 근처에서 달라붙습니다.' }),
      head('위치'), row('가로', pos('bgX', 'dx'), ar('left', -1, 0, '왼쪽으로 1픽셀'), ar('right', 1, 0, '오른쪽으로 1픽셀')), row('세로', pos('bgY', 'dy'), ar('up', 0, -1, '위로 1픽셀'), ar('down', 0, 1, '아래로 1픽셀')),
      el('p', { className: 'hint', textContent: '화면에서 끌면 가운데와 화면 끝에 달라붙습니다. 그다음 화살표 단추나 키보드 화살표로 1픽셀씩 옮기세요. 0은 가운데입니다.' }),
      row('', el('button', { className: 'mini wide', textContent: '처음 상태로', onclick: () => { S.bgT = { zoom: 1, dx: 0, dy: 0 }; rebuildBg(); buildPanel(); } })),
      head('빈 곳 채우기'), row('방식', ...[['color', '단색'], ['blur', '같은 그림을 흐리게']].map(([v, t]) => { const b = el('button', { className: 'seg' + (S.bgFillMode === v ? ' on' : ''), textContent: t }); b.onclick = () => { S.bgFillMode = v; rebuildBg(); buildPanel(); }; return b; })),
      ...(S.bgFillMode === 'color' ? [row('색', fill)] : []), el('p', { className: 'hint', textContent: '이미지를 줄여서 화면에 빈 곳이 생길 때 채우는 방식입니다.' }));
    return;
  }
  if (S.sel === 'eq' && !S.eq) { P.append(el('p', { className: 'hint', textContent: '위에서 이퀄라이저 파일을 넣거나 프리셋을 고르세요.' })); return; }

  if (S.sel === 'lyr') P.append(head('표시'), row('줄 수',
    ...[[1, '한 줄'], [2, '두 줄'], [3, '세 줄']].map(([v, t]) => { const b = el('button', { className: 'seg' + (L.mode === v ? ' on' : ''), textContent: t }); b.onclick = () => { L.mode = v; buildPanel(); }; return b; })),
    row('전환', el('div', { className: 'segs' }, ...[['none', '없음'], ['fade', '사라지기'], ['cross', '교차'], ['float', '떠오르기'], ['scroll', '스크롤']].filter(([v]) => v !== 'scroll' || L.mode > 1).map(([v, t]) => { const b = el('button', { className: 'seg' + (animOf(L) === v ? ' on' : ''), textContent: t }); b.onclick = () => { L.anim = v; buildPanel(); }; return b; }))));
  if (S.sel === 'lyr' && animOf(L) !== 'none') {      // 지금 고른 전환의 시간
    const an = animOf(L), A = L.adur ??= {}; A[an] ??= ADUR[an]; const r = range(A, an, .05, 1, .01), v = el('span', { className: 'hint', textContent: A[an].toFixed(2) + '초' });
    r.addEventListener('input', () => v.textContent = A[an].toFixed(2) + '초'); P.append(row('전환 시간', r, v));
  }
  if (S.sel === 'ttl') {
    const ti = el('input', { value: L.title, placeholder: '곡 제목' }), ar = el('input', { value: L.artist, placeholder: '아티스트 이름' });
    ti.oninput = () => L.title = ti.value; ar.oninput = () => L.artist = ar.value;
    P.append(head('글자'), row('제목', ti), row('이름', ar));
  }

  // 위치: 아홉 칸 + 여백
  const grid = el('div', { className: 'grid9' });
  for (const ay of [0, .5, 1]) for (const ax of [0, .5, 1]) { const b = el('button', { className: L.ax === ax && L.ay === ay ? 'on' : '' }); b.onclick = () => { L.ax = ax; L.ay = ay; buildPanel(); }; grid.append(b); }
  const mxI = num(L, 'mx', 0, W, 1), myI = num(L, 'my', 0, H, 1); mxI.disabled = L.ax === .5; myI.disabled = L.ay === .5; mxI.id = 'mxI'; myI.id = 'myI';
  P.append(head('위치'), el('div', { className: 'posrow' }, grid, el('div', {}, row('가로 여백', mxI), row('세로 여백', myI), el('p', { className: 'hint', textContent: '화면에서 직접 끌어 옮길 수 있습니다.' }))));

  // 크기
  const sz = S.sel === 'eq' ? [range(L, 'size', .3, 3, .01)] : [range(L, 'size', 20, 240, 1)]; sz[0].id = 'sizeI';
  P.append(head('크기'), row(S.sel === 'eq' ? '배율' : '글자 크기', ...sz), el('p', { className: 'hint', textContent: '화면에서 모서리 네모를 끌어도 됩니다.' }));
  if (S.sel !== 'eq') {      // 정렬과 줄 간격(가사는 두 줄일 때, 제목은 제목과 이름 사이)
    const ta = L.ta ?? L.ax, d = S.sel === 'lyr' ? .16 : .12; L.lh ??= d;      // 줄 간격은 기본값이 조절바 가운데: 줄이거나 늘린다
    P.append(head('정렬'), row('정렬', ...[[0, '왼쪽'], [.5, '가운데'], [1, '오른쪽']].map(([v, t]) => { const b = el('button', { className: 'seg' + (ta === v ? ' on' : ''), textContent: t }); b.onclick = () => { L.ta = v; buildPanel(); }; return b; })));
    if (S.sel === 'ttl' || L.mode > 1) P.append(row('줄 간격', range(L, 'lh', d - .6, d + .6, .01)));
  }

  if (S.sel === 'eq' && S.eq.meta.kind === 'live') P.append(el('p', { className: 'hint', textContent: '이 프리셋은 음원의 소리 크기에 맞춰 저절로 움직입니다. 박자를 맞출 필요가 없습니다.' }));
  if (S.sel === 'eq' && S.eq.meta.kind !== 'live') { P.append(el('p', { className: 'hint', textContent: '곡 전용 이퀄라이저는 색과 효과가 이미 들어 있어 위치와 크기만 조절합니다.' })); return; }

  if (S.sel !== 'eq') {      // 글꼴: 각 글꼴로 쓴 예시를 보고 고른다
    const sample = (S.sel === 'lyr' ? S.cues.find(c => c.text)?.text : L.title) || '가사 한 줄이 이렇게 보입니다';
    const list = el('div', { className: 'fonts' });
    for (const f of S.fonts) { const b = el('button', { className: L.font === f.family ? 'on' : '' }, el('span', { className: 'fs', textContent: sample, style: `font-family:"${f.family}"` }), el('span', { className: 'fn', textContent: f.name })); b.onclick = () => { L.font = f.family; buildPanel(); }; list.append(b); }
    const up = el('input', { type: 'file', accept: '.ttf,.otf,.woff,.woff2', hidden: true }); up.onchange = () => up.files[0] && addUserFont(up.files[0]);
    P.append(head('글꼴'), list, el('button', { className: 'btn ghost', innerHTML: ICON.upload + ' 내 글꼴 파일 올리기', onclick: () => up.click() }), up);
  }
  const st = L.st;
  // 조절바 하나가 고른 효과(이름이나 체크 칸을 누른 것)의 값을 바꾼다: 테두리 두께 / 그림자 간격 / 빛번짐 넓이
  const FX = { o: ['oOn', '테두리', 'oC', 'oW', 1, 24], s: ['sOn', '그림자', 'sC', 'sD', 0, 30], g: ['gOn', '빛번짐', 'gC', 'gS', 2, 60] }, bar = el('input', { type: 'range', id: 'fxBar' }), fxRows = {};
  const pick = k => { fxSel = k; const f = FX[k]; bar.min = f[4]; bar.max = f[5]; bar.value = st[f[3]]; for (const q in fxRows) fxRows[q].classList.toggle('fxon', q === k); };
  bar.oninput = () => st[FX[fxSel][3]] = +bar.value;
  const fxRow = k => { const [on, name, c] = FX[k], i = el('input', { type: 'checkbox', checked: st[on] }); i.onchange = () => { st[on] = i.checked; pick(k); }; return fxRows[k] = row('', el('span', { className: 'chk' }, i, el('span', { className: 'fxn', textContent: name, onclick: () => pick(k) })), color(st, c)); };
  P.append(head('색과 효과'),
    row(S.sel === 'eq' ? '색' : '글자색', color(st, 'fC')),
    ...Object.keys(FX).map(fxRow), row('', bar));
  pick(fxSel);
}
$$('.ltab').forEach(b => b.onclick = () => { S.sel = b.dataset.l; buildPanel(); });

// 화면에서 끌어 옮기기, 모서리로 크기 조절
const toCv = e => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height }; };
let dragging = null;
stage.onpointerdown = e => {
  const p = toCv(e);
  if (S.sel === 'bg') { if (!S.bgImg) return; dragging = { mode: 'bg', px: p.x, py: p.y, dx: S.bgT.dx, dy: S.bgT.dy }; stage.setPointerCapture(e.pointerId); return e.preventDefault(); }
  if (e.target.id === 'handle' && S.boxes[S.sel]) { const b = S.boxes[S.sel], c = { x: b.x + b.w / 2, y: b.y + b.h / 2 }; dragging = { mode: 'size', c, d0: Math.hypot(p.x - c.x, p.y - c.y) || 1, s0: S.L[S.sel].size }; }
  else {
    const hit = [S.sel, 'lyr', 'ttl', 'eq'].find(k => { const b = S.boxes[k]; return b && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h; });
    if (!hit) return; if (hit !== S.sel) { S.sel = hit; buildPanel(); }
    dragging = { mode: 'move', ox: p.x - S.boxes[hit].x, oy: p.y - S.boxes[hit].y };
  }
  stage.setPointerCapture(e.pointerId); e.preventDefault();
};
stage.onpointermove = e => {
  if (!dragging) return;
  if (dragging.mode === 'bg') {      // 배경 끌기: 가운데와 화면 끝에 달라붙는다
    const q = toCv(e), T = S.bgT, bmp = S.bgImg, k = Math.max(W / bmp.width, H / bmp.height) * T.zoom, hx = (W - bmp.width * k) / 2, hy = (H - bmp.height * k) / 2, SN = 28;
    const snap = (v, h, line, side) => { for (const [c, at] of [[0, '50%'], [-h, '0%'], [h, 'calc(100% - 2px)']]) if (Math.abs(v - c) < SN) { line.hidden = false; line.style[side] = at; return c; } line.hidden = true; return Math.round(v); };
    T.dx = snap(dragging.dx + q.x - dragging.px, hx, $('#gv'), 'left'); T.dy = snap(dragging.dy + q.y - dragging.py, hy, $('#gh'), 'top');
    return rebuildBg();
  }
  const p = toCv(e), L = S.L[S.sel], b = S.boxes[S.sel]; if (!b) return;
  if (dragging.mode === 'size') { const f = Math.hypot(p.x - dragging.c.x, p.y - dragging.c.y) / dragging.d0; L.size = S.sel === 'eq' ? clamp(+(dragging.s0 * f).toFixed(2), .3, 3) : clamp(Math.round(dragging.s0 * f), 20, 240); if ($('#sizeI')) $('#sizeI').value = L.size; return; }
  const nx = p.x - dragging.ox, ny = p.y - dragging.oy, SNAP = 36;
  if (Math.abs(nx + b.w / 2 - W / 2) < SNAP) L.ax = .5; else if (nx + b.w / 2 < W / 2) { L.ax = 0; L.mx = Math.max(0, Math.round(nx)); } else { L.ax = 1; L.mx = Math.max(0, Math.round(W - nx - b.w)); }
  if (Math.abs(ny + b.h / 2 - H / 2) < SNAP) L.ay = .5; else if (ny + b.h / 2 < H / 2) { L.ay = 0; L.my = Math.max(0, Math.round(ny)); } else { L.ay = 1; L.my = Math.max(0, Math.round(H - ny - b.h)); }
  $('#gv').hidden = L.ax !== .5; $('#gh').hidden = L.ay !== .5;
};
stage.onpointerup = stage.onpointercancel = () => { if (dragging) { dragging = null; $('#gv').hidden = $('#gh').hidden = true; $('#gv').style.left = $('#gh').style.top = '50%'; buildPanel(); } };

/* ---------- 화면 갱신 ---------- */
function tick() {
  let t = audio.currentTime || 0;
  const cut = step === 4 && S.crop.on && S.dur ? span() : null, lo = cut ? cut.a : 0, hi = cut ? cut.b : S.dur || 0;      // 만들기 화면에서 구간을 자르면 재생 막대도 그 구간만
  if (+seek.min !== lo || +seek.max !== hi) { seek.min = lo; seek.max = hi; }
  if (cut && (t < lo || t > hi)) { audio.currentTime = t = clamp(t, lo, hi); }
  if (document.activeElement !== seek) seek.value = t;
  $('#time').textContent = `${fmt(t)} / ${fmt(S.dur)}`;
  if (step === 2) { const i = activeCue(t); $('#live').textContent = i >= 0 ? S.cues[i].text : ''; $$('#rows tr.on').forEach(r => r.classList.remove('on')); if (i >= 0) $('#row' + i)?.classList.add('on'); }
  if (S.bgVid) { if (step >= 3) S.vidImg = syncVid(step === 4 && S.crop.on ? clamp(t, span().a, span().b) : t, !audio.paused); else S.bgVid.clips.forEach(c => c.el.pause()); }      // 배경 영상을 노래 시각에 맞춰 재생
  if (step === 3) {
    S.boxes = draw(cg, t, audio.paused); const b = S.boxes[S.sel]; selbox.hidden = !b;
    const hit = (p, q) => p && q && p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h, B = S.boxes;
    $('#overlap').hidden = !(hit(B.lyr, B.eq) || hit(B.lyr, B.ttl) || hit(B.eq, B.ttl));
    if (b) Object.assign(selbox.style, { left: b.x / W * 100 + '%', top: b.y / H * 100 + '%', width: b.w / W * 100 + '%', height: b.h / H * 100 + '%' });
  }
  if (step === 4) {      // 완성 영상과 똑같이 미리보기(구간, 전환, 소리 크기)
    const { a, b } = span(); if (!audio.paused && b > a && t >= b) { audio.pause(); audio.currentTime = b; }
    const tv = clamp(t - a, 0, b - a); frame(pg, tv, b - a); audio.volume = S.fx.audio ? clamp(gain(tv, b - a), 0, 1) : 1;
  }
  requestAnimationFrame(tick);
}

/* ---------- 4. 영상 뽑기 ---------- */
async function readWav(file) {     // WAV 안의 소리 데이터를 손대지 않고 그대로 꺼낸다
  const buf = await file.arrayBuffer(), dv = new DataView(buf), id = p => String.fromCharCode(...new Uint8Array(buf, p, 4));
  if (buf.byteLength < 44 || id(0) !== 'RIFF' || id(8) !== 'WAVE') return null;
  let p = 12, f = null;
  while (p + 8 <= buf.byteLength) {
    const sz = dv.getUint32(p + 4, true);
    if (id(p) === 'fmt ') { let tag = dv.getUint16(p + 8, true); if (tag === 0xFFFE && sz >= 26) tag = dv.getUint16(p + 32, true); f = { tag, ch: dv.getUint16(p + 10, true), sr: dv.getUint32(p + 12, true), bits: dv.getUint16(p + 22, true) }; }
    if (id(p) === 'data' && f) {
      const codec = f.tag === 1 ? { 8: 'pcm-u8', 16: 'pcm-s16', 24: 'pcm-s24', 32: 'pcm-s32' }[f.bits] : f.tag === 3 ? { 32: 'pcm-f32', 64: 'pcm-f64' }[f.bits] : null;
      if (!codec) return null; const bpf = f.ch * f.bits / 8, len = Math.min(sz, buf.byteLength - p - 8);
      return { ...f, codec, bpf, data: new Uint8Array(buf, p + 8, len - len % bpf) };
    }
    p += 8 + sz + (sz & 1);
  }
  return null;
}
async function videoPcm(V) {      // 배경 영상의 소리를 풀어, 노래 0초~끝에 맞춘 소리로 만든다(영상 시작 맞춤 반영)
  const inp = new MB.Input({ source: new MB.BlobSource(V.clips[0].file), formats: MB.ALL_FORMATS }), tr = await inp.getPrimaryAudioTrack();
  if (!tr) throw new Error('배경 영상에 소리가 없습니다. 담을 소리를 음원으로 바꿔 주세요');
  if (!(await tr.canDecode())) throw new Error('배경 영상의 소리를 이 브라우저에서 풀 수 없습니다');
  const sr = tr.sampleRate, ch = tr.numberOfChannels, n = Math.round((S.dur || V.clips[0].dur) * sr), chans = [...Array(ch)].map(() => new Float32Array(n));
  for await (const { buffer, timestamp } of new MB.AudioBufferSink(tr).buffers()) {
    const at = Math.round((timestamp + V.start) * sr);      // 영상 시각 x 는 노래 시각 x + 시작 맞춤
    for (let c = 0; c < ch; c++) { const d = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)); for (let i = Math.max(0, -at); i < d.length && at + i < n; i++) chans[c][at + i] = d[i]; }
  }
  inp.dispose?.(); return { sr, ch, n, chans };
}
function to16(w) {      // WAV 소리를 16비트로 바꾼다. 아주 작은 잡음(TPDF 디더)을 섞어 비트를 줄일 때 생기는 거친 소리를 막는다
  const dv = new DataView(w.data.buffer, w.data.byteOffset, w.data.byteLength), bps = w.bits / 8, n = w.data.byteLength / bps, out = new Int16Array(n);
  const rd = w.codec === 'pcm-s24' ? i => { const p = i * 3, v = dv.getUint8(p) | dv.getUint8(p + 1) << 8 | dv.getInt8(p + 2) << 16; return v / 8388608; }
    : w.codec === 'pcm-s32' ? i => dv.getInt32(i * 4, true) / 2147483648 : w.codec === 'pcm-f32' ? i => dv.getFloat32(i * 4, true)
    : w.codec === 'pcm-f64' ? i => dv.getFloat64(i * 8, true) : i => (dv.getUint8(i) - 128) / 128;
  for (let i = 0; i < n; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(rd(i) * 32767 + Math.random() - Math.random())));
  return { ...w, tag: 1, bits: 16, codec: 'pcm-s16', bpf: w.ch * 2, data: new Uint8Array(out.buffer) };
}
function setCropFromLines() { const C = S.crop; if (S.cues[C.from]?.start != null && S.cues[C.to]?.start != null) { C.a = Math.max(0, S.cues[C.from].start); C.b = Math.min(S.dur || Infinity, endOf(C.to)); } else { C.a = 0; C.b = S.dur; } }
function buildOut() {
  const P = $('#outPanel'), C = S.crop, F = S.fx; P.replaceChildren();
  const head = t => el('h4', { textContent: t }), row = (label, ...kids) => el('div', { className: 'row' }, el('label', { textContent: label }), ...kids), hint = (t, mo) => el('p', { className: 'hint' }, ...(mo ? lt(t, mo) : [t]));
  const listen = from => { if (!S.audioFile) return; audio.currentTime = Math.max(0, from); audio.play(); };
  const stamped = S.cues.map((c, i) => i).filter(i => S.cues[i].start != null);

  const on = el('input', { type: 'checkbox', checked: C.on });
  on.onchange = () => { C.on = on.checked; if (C.on) { if (!C.b) { C.from = stamped[0] ?? 0; C.to = stamped.at(-1) ?? 0; setCropFromLines(); } F.audio = true; } buildOut(); drawSummary(); };
  P.append(el('h4', {}, el('label', { className: 'hchk' }, '구간 자르기', on)));
  if (C.on) {
    const pick = key => { const s = el('select'); for (const i of stamped) s.append(el('option', { value: i, textContent: `${i + 1}. ${S.cues[i].text.slice(0, 22)}`, selected: C[key] === i }));
      s.onchange = () => { C[key] = +s.value; if (C.to < C.from) key === 'from' ? C.to = C.from : C.from = C.to; setCropFromLines(); buildOut(); drawSummary(); }; return s; };
    const setT = (key, v) => { if (key === 'a') C.a = clamp(v, 0, C.b - .5); else C.b = clamp(v, C.a + .5, S.dur || v); buildOut(); drawSummary(); listen(key === 'a' ? C.a : Math.max(C.a, C.b - 2.5)); };
    const tIn = key => { const inp = el('input', { className: 't', value: fmt(C[key]) }); inp.onchange = () => { const v = parseT(inp.value); if (v == null) inp.value = fmt(C[key]); else setT(key, v); };
      const nb = d => el('button', { className: 'mini wide', textContent: (d > 0 ? '+' : '−') + Math.abs(d), onclick: () => setT(key, +(C[key] + d).toFixed(3)) }); return [nb(-1), nb(-.1), inp, nb(.1), nb(1)]; };
    if (stamped.length) P.append(row('시작 줄', pick('from')), row('끝 줄', pick('to')), hint('고른 줄의 시작부터 끝까지로 대강 잡습니다. 아래에서 초 단위로 다듬으세요.'));
    else P.append(hint('시점을 찍은 가사가 없어 줄로 고를 수 없습니다. 아래에 시각을 직접 넣으세요.'));
    P.append(row('시작', ...tIn('a')), row('끝', ...tIn('b')), hint(`영상 길이 ${fmt(C.b - C.a)}. 시각을 바꾸면 그 지점을 바로 들려줍니다.`),
      row('', el('button', { className: 'btn ghost', textContent: '처음부터 듣기', onclick: () => listen(C.a) }), el('button', { className: 'btn ghost', textContent: '끝부분 듣기', onclick: () => listen(C.b - 4) })),
      row('', el('button', { className: 'btn ghost', innerHTML: ICON.download + ' 자른 영상 기준 SRT', onclick: () => { const { a, b } = span(); save(new Blob([makeSrt(a, b)], { type: 'text/plain' }), baseName() + '_cut.srt'); } })));
  }

  P.append(head('파일 형식'), el('div', { className: 'ratios' }, ...[['mov', 'MOV(원본 음질)'], ['mp4', 'MP4(AAC 압축)']].map(([v, t]) => { const b = el('button', { className: 'seg' + (S.fmt === v ? ' on' : ''), textContent: t }); b.onclick = () => { S.fmt = v; buildOut(); drawSummary(); }; return b; })));
  const TYPES = [['none', '없음'], ['black', '검은 화면'], ['white', '흰 화면'], ['blur', '흐림에서 선명하게'], ['zoom', '확대에서 제자리로'], ['wipe', '닦아내기'], ['iris', '원형 열림']];
  const OUT = { blur: '선명함에서 흐리게', zoom: '제자리에서 확대로', iris: '원형 닫힘' }, TYPES_OUT = TYPES.map(([v, t]) => [v, OUT[v] || t]);      // 끝 전환은 거꾸로 재생되므로 이름도 거꾸로
  const view = (title, onclick) => el('button', { className: 'mini end acc', innerHTML: ICON.play, title, onclick });
  const DIRS = [['lr', '왼쪽에서 오른쪽'], ['rl', '오른쪽에서 왼쪽'], ['tb', '위에서 아래'], ['bt', '아래에서 위']];
  const opt = (obj, key, list) => { const s = el('select'); for (const [v, t] of list) s.append(el('option', { value: v, textContent: t, selected: obj[key] === v })); s.onchange = () => { obj[key] = s.value; buildOut(); drawSummary(); }; return s; };
  const secs = key => { const i = el('input', { type: 'number', value: F[key], min: 0, max: 15, step: .1 }); i.oninput = () => { F[key] = clamp(+i.value || 0, 0, 15); }; return i; };
  P.append(head('시작과 끝 화면전환'),
    row('시작', opt(F, 'inType', TYPES), secs('inDur'), el('span', { className: 'hint', textContent: '초' }), view('시작 전환 보기', () => listen(span().a))), ...(F.inType === 'wipe' ? [row('', opt(F, 'inDir', DIRS))] : []),
    row('끝', opt(F, 'outType', TYPES_OUT), secs('outDur'), el('span', { className: 'hint', textContent: '초' }), view('끝 전환 보기', () => listen(span().b - F.outDur - 1.5))), ...(F.outType === 'wipe' ? [row('', opt(F, 'outDir', DIRS))] : []));
  const au = el('input', { type: 'checkbox', checked: F.audio }); au.onchange = () => { F.audio = au.checked; drawSummary(); };
  P.append(el('label', { className: 'chk free' }, au, '소리도 같은 길이로 서서히 키우고 줄이기'));
}
function wavFloat(w) {      // WAV 소리를 압축기에 넣을 수 있게 소수 값으로 풀기(MP4용)
  const n = w.data.byteLength / w.bpf, bps = w.bits / 8, dv = new DataView(w.data.buffer, w.data.byteOffset, w.data.byteLength), chans = [...Array(w.ch)].map(() => new Float32Array(n));
  const rd = w.tag === 3 ? (bps === 4 ? p => dv.getFloat32(p, true) : p => dv.getFloat64(p, true)) : bps === 1 ? p => (dv.getUint8(p) - 128) / 128 : bps === 2 ? p => dv.getInt16(p, true) / 32768
    : bps === 3 ? p => (dv.getUint8(p) | dv.getUint8(p + 1) << 8 | dv.getInt8(p + 2) << 16) / 8388608 : p => dv.getInt32(p, true) / 2147483648;
  for (let i = 0; i < n; i++) for (let c = 0; c < w.ch; c++) chans[c][i] = rd(i * w.bpf + c * bps);
  return { sr: w.sr, ch: w.ch, n, chans };
}
function drawSummary() {
  const n = S.cues.filter(c => c.start != null && c.text).length;
  $('#summary').replaceChildren(...[
    ['영상', `${W}x${H} (${S.ratio}), ${FPS}fps`], ['길이', !S.dur ? '음원 없음' : S.crop.on ? `${fmt(span().b - span().a)} (원곡의 ${fmt(span().a)} ~ ${fmt(span().b)})` : fmt(S.dur)], ['가사', `${n}줄` + (n < S.cues.length ? ` (시점이 없는 ${S.cues.length - n}줄은 빠짐)` : '')],
    ['파일', S.fmt === 'mp4' ? 'MP4' : 'MOV'], ['이퀄라이저', S.eq ? S.eq.label : '없음'],
  ].map(([k, v]) => el('div', { className: 'row' }, el('label', { textContent: k }), el('span', { textContent: v }))));
}
let cancelled = false;
$('#cancel').onclick = () => cancelled = true;

// 영상을 메모리에 쌓지 않고 브라우저 전용 저장 공간의 임시 파일에 바로 쓴다(지원하지 않으면 메모리 방식으로 돌아감)
const TMP = 'lyricvideo-tmp', LOCK = 'lyricvideo-render'; let releaseLock = null;
const hasDisk = () => !!navigator.storage?.getDirectory && 'createWritable' in (window.FileSystemFileHandle?.prototype || {});
const removeTmp = async () => { try { await (await navigator.storage.getDirectory()).removeEntry(TMP); } catch {} };
function takeLock() {      // 이 창이 임시 파일을 쓰고 있다는 표시. 다른 창이 이미 쓰는 중이면 false
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise(res => navigator.locks.request(LOCK, { ifAvailable: true }, lock => { if (!lock) return res(false); res(true); return new Promise(r => releaseLock = r); }));
}
const dropLock = () => { releaseLock?.(); releaseLock = null; };
async function cleanTmp() {      // 지난번에 남은 임시 파일 지우기. 다른 창이 쓰는 중이면 건드리지 않는다
  if (!hasDisk() || releaseLock) return; if (await takeLock()) { await removeTmp(); dropLock(); }
}
async function openDisk(est) {   // 임시 파일 열기. 못 쓰는 상황이면 null
  if (!hasDisk()) return null;
  if (!releaseLock && !(await takeLock())) return null;
  await removeTmp();
  try {
    const e = await navigator.storage.estimate(); if (e.quota - e.usage < est * 2.2) throw new Error('저장 공간 부족');
    const handle = await (await navigator.storage.getDirectory()).getFileHandle(TMP, { create: true }); return { handle, writable: await handle.createWritable() };
  } catch { await removeTmp(); dropLock(); return null; }
}
cleanTmp();

/* ---------- 배경 업스케일: 영상을 만들기 직전에, 배경이 화면보다 작게 쓰이면 물어보고 키운다 ---------- */
const UP_FAIL = 'lyricvid-up-fail', UP_RUN = 'lyricvid-up-run';      // 처리 도중 탭이 꺼지면 UP_RUN 이 남아 다음에 열 때 실패로 센다
try { if (localStorage.getItem(UP_RUN)) { localStorage.removeItem(UP_RUN); localStorage.setItem(UP_FAIL, (+localStorage.getItem(UP_FAIL) || 0) + 1); } } catch {}
async function upscaleBg(st, bar) {
  const src = S.bgSrc; if (!src || S.bgVid) return;      // 배경이 영상이면 업스케일하지 않는다
  const need = Math.max(W / src.width, H / src.height) * S.bgT.zoom;      // 원본 한 픽셀이 화면에서 몇 배로 늘어나는지
  if (need <= (S.bgUp || 1) * 1.001 || S.bgUp >= 4) return;
  let fails = 0; try { fails = +localStorage.getItem(UP_FAIL) || 0; } catch {}
  if (fails >= 2) { alert('메모리가 부족해 이 기기에서는 배경 업스케일을 할 수 없습니다. 원본 그대로 영상을 만듭니다.'); return; }
  const U = await import('./upscale.js'), gpu = await U.hasGpu();
  if (!confirm(`배경 이미지가 화면보다 작습니다(${need.toFixed(2)}배 필요). 업스케일할까요?` + (fails ? '\n지난번에 실패했습니다. 한 번 더 시도합니다.' : '') + (gpu ? '' : '\n이 기기는 그래픽 가속이 안 돼 몇 분 걸릴 수 있습니다.') + '\n취소를 누르면 원본 그대로 만듭니다.')) return;
  try { localStorage.setItem(UP_RUN, '1'); } catch {}
  try {
    const up = await U.upscale(src, need, gpu, p => { if (cancelled) throw new Error('cancel'); bar.value = p; st.textContent = `배경 업스케일 중… ${Math.round(p * 100)}%`; });
    S.bgImg = up; S.bgUp = up.width / src.width; rebuildBg(); $('#bgName').textContent = `${S.bgFile} (${src.width}x${src.height} → ${up.width}x${up.height})`;
    try { localStorage.removeItem(UP_FAIL); } catch {}
  } catch (err) {
    if (err.message === 'cancel') throw err;
    try { localStorage.setItem(UP_FAIL, fails + 1); } catch {}
    alert(fails ? '메모리가 부족해 이 기기에서는 배경 업스케일을 할 수 없습니다. 원본 그대로 영상을 만듭니다.' : '배경 업스케일에 실패했습니다. 원본 그대로 영상을 만듭니다. 다음에 한 번 더 시도할 수 있습니다.');
  } finally { try { localStorage.removeItem(UP_RUN); } catch {} bar.value = 0; }
}
$('#render').onclick = async () => {
  if (!S.audioFile) return alert('음원을 먼저 넣어 주세요.');
  if (!window.VideoEncoder) return alert('이 브라우저에서는 영상을 만들 수 없습니다. 컴퓨터의 크롬이나 엣지에서 열어 주세요.');
  const st = $('#status'), bar = $('#prog'); cancelled = false; audio.pause(); S.rendering = true;
  $('#render').disabled = true; $('#cancel').hidden = false; $('#result').replaceChildren(); bar.hidden = false; bar.value = 0;
  let out, disk = null, vr = null;
  try {
    await upscaleBg(st, bar); await loadAllFonts(); st.textContent = '음원을 읽는 중…'; if (S.eq?.meta.kind === 'live') await ensureLevels();
    let wav = null, pcm = null;
    if (S.bgVid?.once && S.bgVid.audio === 'video') { st.textContent = '영상 소리를 읽는 중…'; pcm = await videoPcm(S.bgVid); }      // 영상 소리를 노래 시간에 맞춰 담는다
    else wav = await readWav(S.audioFile);
    if (!wav && !pcm) {   // WAV가 아니면 소리를 풀어서 압축 없이 담는다
      const ac = new AudioContext(), ab = await ac.decodeAudioData(await S.audioFile.arrayBuffer()); ac.close();
      pcm = { sr: ab.sampleRate, ch: ab.numberOfChannels, n: ab.length, chans: [...Array(ab.numberOfChannels)].map((_, c) => ab.getChannelData(c)) };
    }
    const mp4 = S.fmt === 'mp4', raw = wav && !mp4;
    if (raw && wav.codec !== 'pcm-s16') { st.textContent = '소리를 16비트로 바꾸는 중…'; wav = to16(wav); }      // 24·32비트 PCM이 든 MOV는 갤럭시 갤러리 등에서 재생이 안 돼 16비트로 담는다      // raw: WAV 소리 데이터를 그대로 옮겨 담는 경우
    if (wav && mp4) pcm = wavFloat(wav);
    const estDur = S.crop.on ? span().b - span().a : (S.dur || 600), est = estDur * ((S.bgVid ? BITRATE_VID : BITRATE) * W * H / (2560 * 1440) / 8 + (raw ? wav.sr * wav.bpf : mp4 ? 32000 : pcm.sr * pcm.ch * 2));
    disk = await openDisk(est);
    const format = mp4 ? new MB.Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }) : new MB.MovOutputFormat();
    out = new MB.Output({ format, target: disk ? new MB.StreamTarget(disk.writable, { chunked: true, chunkSize: 4 * 1048576 }) : new MB.BufferTarget() });
    let aCodec = 'pcm-s16';
    if (mp4) { aCodec = await MB.getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: pcm.ch, sampleRate: pcm.sr, bitrate: 256e3 }); if (!aCodec) throw new Error('이 브라우저가 MP4용 소리 압축을 지원하지 않습니다. MOV로 뽑아 주세요'); }
    const br = Math.round((S.bgVid ? BITRATE_VID : BITRATE) * W * H / (2560 * 1440)),      // 배경이 움직이면 용량을 올린다
      codec = await MB.getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H, bitrate: br });
    if (!codec) throw new Error(`이 브라우저가 ${W}x${H} 영상 압축을 지원하지 않습니다`);
    const ec = mk(W, H), eg = ec.getContext('2d'), vs = new MB.CanvasSource(ec, { codec, bitrate: br, keyFrameInterval: 5 });
    const as = raw ? new MB.EncodedAudioPacketSource(wav.codec) : new MB.AudioSampleSource(mp4 ? { codec: aCodec, bitrate: 256e3 } : { codec: 'pcm-s16' });
    out.addVideoTrack(vs, { frameRate: FPS }); out.addAudioTrack(as); await out.start();
    const sr = raw ? wav.sr : pcm.sr, allS = raw ? wav.data.byteLength / wav.bpf : pcm.n, { a, b } = S.crop.on ? span() : { a: 0, b: allS / sr };
    const s0 = Math.min(allS - 1, Math.round(a * sr)), totalS = Math.max(1, Math.min(allS, Math.round(b * sr)) - s0), dur = totalS / sr, frames = Math.ceil(dur * FPS), t0 = performance.now();
    const fi = S.fx.audio ? Math.round(S.fx.inDur * sr) : 0, fo = S.fx.audio ? Math.round(S.fx.outDur * sr) : 0, faded = n => (fi || fo) && (sent < fi || sent + n > totalS - fo);
    let sent = 0;
    const pushAudio = async upto => {       // 영상 진행에 맞춰 소리를 1초씩 넣는다
      while (sent < totalS && sent / sr < upto) {
        const n = Math.min(sr, totalS - sent);
        if (raw) { let bytes = wav.data.subarray((s0 + sent) * wav.bpf, (s0 + sent + n) * wav.bpf); if (faded(n)) bytes = fadePcm(bytes.slice(), wav, sent, totalS, fi, fo);
          await as.add(new MB.EncodedPacket(bytes, 'key', sent / sr, n / sr), sent ? undefined : { decoderConfig: { codec: wav.codec, numberOfChannels: wav.ch, sampleRate: sr } }); }
        else { const d = new Float32Array(n * pcm.ch); for (let c = 0; c < pcm.ch; c++) d.set(pcm.chans[c].subarray(s0 + sent, s0 + sent + n), c * n);
          if (faded(n)) for (let i = 0; i < n; i++) { const gn = cosw(fi ? Math.min(1, (sent + i) / fi) : 1) * cosw(fo ? Math.min(1, (totalS - 1 - sent - i) / fo) : 1); if (gn < 1) for (let c = 0; c < pcm.ch; c++) d[c * n + i] *= gn; }
          const s = new MB.AudioSample({ data: d, format: 'f32-planar', numberOfChannels: pcm.ch, sampleRate: sr, timestamp: sent / sr }); await as.add(s); s.close(); }
        sent += n;
      }
    };
    vr = S.bgVid ? await vidReader(S.bgVid.clips) : null; S.vidImg = null;
    for (let i = 0; i < frames; i++) {
      if (cancelled) throw new Error('cancel');
      if (vr) S.vidImg = (await vr.at(a + i / FPS)) || S.vidImg;      // 장면을 못 얻은 순간엔 직전 장면 유지
      frame(eg, i / FPS, dur); await vs.add(i / FPS, 1 / FPS);
      if (i % FPS === FPS - 1) { await pushAudio((i + 1) / FPS); bar.value = i / frames; const el2 = (performance.now() - t0) / 1000; st.textContent = `영상 만드는 중… ${Math.round(i / frames * 100)}% (남은 시간 약 ${Math.ceil(el2 / (i + 1) * (frames - i) / 60)}분)`; }
    }
    await pushAudio(Infinity); st.textContent = '파일로 묶는 중…'; await out.finalize();
    const mime = mp4 ? 'video/mp4' : 'video/quicktime', blob = disk ? (f => f.slice(0, f.size, mime))(await disk.handle.getFile()) : new Blob([out.target.buffer], { type: mime }), name = baseName() + (S.crop.on ? '_cut' : '') + (S.ratio === '16:9' ? '' : '_' + S.ratio.replace(':', 'x')) + (mp4 ? '.mp4' : '.mov'); bar.value = 1;
    st.textContent = (mp4 && (aCodec !== 'aac' || codec !== 'avc') ? '이 브라우저가 H.264나 AAC를 지원하지 않아 다른 방식으로 담았습니다. 텔레비전이나 모니터에서 안 열릴 수 있으니 크롬이나 엣지에서 다시 뽑아 보세요.' : '');
    $('#result').append(el('button', { className: 'btn', innerHTML: ICON.download + ` 저장: ${Math.round(blob.size / 1048576)}MB`, title: name, onclick: () => save(blob, name) }));
    if (S.bgUp > 1) $('#result').append(el('button', { className: 'btn ghost', innerHTML: ICON.download + ' 배경', title: '업스케일한 배경 이미지 저장', onclick: async () => { const c = mk(S.bgImg.width, S.bgImg.height); c.getContext('2d').drawImage(S.bgImg, 0, 0); save(await new Promise(r => c.toBlob(r, 'image/png')), S.bgFile.replace(/\.[^.]+$/, '') + `_${S.bgImg.width}x${S.bgImg.height}.png`); } }));
    window.__lastBlob = blob; window.__lastMode = disk ? 'disk' : 'memory'; save(blob, name);
  } catch (err) {
    if (out && out.state !== 'finalized') await out.cancel().catch(() => {});
    if (disk) { await removeTmp(); dropLock(); }
    st.textContent = err.message === 'cancel' ? '취소했습니다.' : '실패: ' + err.message; if (err.message !== 'cancel') console.error(err);
  }
  if (vr) { await vr.close(); S.vidImg = null; }
  S.rendering = false;
  $('#render').disabled = false; $('#cancel').hidden = true;
};

/* ---------- 작업 저장·불러오기와 내 스타일 ---------- */
const STYLE_KEY = 'lyricvideo-style';
function collect(full) {      // full=true 는 작업 전체(가사·시점 포함), false 는 꾸밈만(내 스타일)
  const L = JSON.parse(JSON.stringify(S.L)), name = fam => S.fonts.find(f => f.family === fam)?.name || S.wantFont?.[fam] || '';
  L.lyr.font = S.fonts.find(f => f.family === S.L.lyr.font)?.name ?? S.wantFont?.lyr ?? ''; L.ttl.font = S.fonts.find(f => f.family === S.L.ttl.font)?.name ?? S.wantFont?.ttl ?? '';
  const o = { app: 'lyricvideo', v: 1, ratio: S.ratio, fmt: S.fmt, bgFill: S.bgFill, bgFillMode: S.bgFillMode, fx: { ...S.fx }, L, eqFile: S.eqFile || '' };
  if (!full) { o.L.ttl.title = o.L.ttl.artist = ''; return o; }
  return { ...o, cues: S.cues, rec: S.rec, crop: { ...S.crop }, bgT: { ...S.bgT } };
}
async function applyState(o) {
  if (o?.app !== 'lyricvideo') throw new Error('이 앱에서 저장한 파일이 아닙니다');
  for (const k of ['lyr', 'eq', 'ttl']) if (o.L?.[k]) { const { st, font, ...rest } = o.L[k]; Object.assign(S.L[k], rest); Object.assign(S.L[k].st, st || {}); }
  S.wantFont = { lyr: o.L?.lyr?.font || '', ttl: o.L?.ttl?.font || '' };
  for (const k of ['lyr', 'ttl']) { const f = S.fonts.find(f => f.name === S.wantFont[k]); if (f) S.L[k].font = f.family; }
  if (o.fx) Object.assign(S.fx, o.fx); if (o.fmt) S.fmt = o.fmt; if (o.bgFill) S.bgFill = o.bgFill; if (o.bgFillMode) S.bgFillMode = o.bgFillMode;
  if (o.cues) { S.cues = o.cues.map(c => ({ text: String(c.text ?? ''), start: c.start ?? null, end: c.end ?? null })); S.rec = Math.min(o.rec ?? S.cues.length, S.cues.length); $('#lyrics').value = S.cues.map(c => c.text).join('\n'); }
  if (o.crop) Object.assign(S.crop, o.crop); if (o.bgT) S.bgT = { zoom: 1, dx: 0, dy: 0, ...o.bgT };
  if (RATIOS.some(r => r[0] === o.ratio)) setRatio(o.ratio); else rebuildBg();
  sprites.clear(); loadAllFonts();
  if (o.eqFile !== undefined && o.eqFile !== (S.eqFile || '')) { await presetsReady; const sel = $('#eqPreset'); o.eqFile = o.eqFile.replace(/\.zip$/, '.json'); if (!o.eqFile || [...sel.options].some(x => x.value === o.eqFile)) { sel.value = o.eqFile; await sel.onchange({ target: sel }); } }
  go(step);
}
$('#projSave').onclick = () => save(new Blob([JSON.stringify(collect(true), null, 1)], { type: 'application/json' }), baseName() + '_작업.json');
$('#fProj').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (S.cues.some(c => c.start != null) && !confirm('지금 작업 중인 가사와 시점이 불러온 내용으로 바뀝니다. 계속할까요?')) return;
  try { await applyState(JSON.parse(await f.text())); note('작업을 불러왔습니다. 음원, 배경 이미지, 곡 전용 이퀄라이저 파일은 다시 넣어 주세요.'); } catch (err) { alert('불러오지 못했습니다: ' + err.message); }
};
const note = t => { $('#styleNote').textContent = t; };
const STYLE_PREV = 'lyricvideo-style-prev', STYLE_UNDONE = 'lyricvideo-style-undone';      // 저장 직전 스타일, 지금 되돌린 상태인지
$('#styleSave').onclick = () => { try { localStorage.setItem(STYLE_PREV, localStorage.getItem(STYLE_KEY) || ''); localStorage.setItem(STYLE_KEY, JSON.stringify(collect(false))); localStorage.removeItem(STYLE_UNDONE); note('지금 꾸밈을 내 스타일로 저장했습니다. 다음에 열면 자동으로 적용됩니다.'); $('#styleUndo').hidden = false; } catch { alert('이 브라우저에서는 저장할 수 없습니다(사생활 보호 모드일 수 있습니다).'); } };
$('#styleUndo').onclick = async () => {      // 저장 직전 스타일과 지금 스타일을 맞바꾼다. 한 번 누르면 취소, 또 누르면 취소한 저장이 되살아난다
  try {
    const cur = localStorage.getItem(STYLE_KEY) || '', prev = localStorage.getItem(STYLE_PREV) || '', redo = !!localStorage.getItem(STYLE_UNDONE);
    if (prev) localStorage.setItem(STYLE_KEY, prev); else localStorage.removeItem(STYLE_KEY);
    localStorage.setItem(STYLE_PREV, cur); if (redo) localStorage.removeItem(STYLE_UNDONE); else localStorage.setItem(STYLE_UNDONE, '1');
    if (prev) await applyState(JSON.parse(prev));
    note(redo ? '취소했던 스타일 저장을 되살렸습니다.' : prev ? '방금 저장을 취소하고 이전 스타일로 되돌렸습니다. 한 번 더 누르면 취소한 저장이 되살아납니다.' : '방금 저장을 취소했습니다. 이전에 저장한 스타일은 없습니다. 한 번 더 누르면 취소한 저장이 되살아납니다.');
  } catch { alert('스타일을 되돌리지 못했습니다.'); }
};
try { $('#styleUndo').hidden = localStorage.getItem(STYLE_PREV) == null; } catch {}
try { const saved = localStorage.getItem(STYLE_KEY); if (saved) { applyState(JSON.parse(saved)).then(() => note('내 스타일을 불러왔습니다.')).catch(() => {}); } } catch {}

window.__app = { collect, applyState, S, go, draw, frame, setRatio, rebuildBg, buildOut, drawSummary, loadEq, buildPanel, drawTable, drawRec, stamp, blank, undo, span, dims: () => [W, H] };
go(1); tick();
