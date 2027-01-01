/**
 * Waylens Guided Story Controller (Bilingual EN / ES, Multi-City, Responsive Desktop + Mobile).
 */

import { WaylensLayer } from './viz/waylensLayer.js';
import { ALGO_ORDER, getAlgoText } from './ui/algoInfo.js';
import { detectInitialLang, formatInt as fmtInt, saveLang, t } from './ui/i18n.js';

const OPENFREEMAP_DARK_STYLE = 'https://tiles.openfreemap.org/styles/dark';

class WorkerClient {
  constructor() {
    this.worker = new Worker(new URL('./engine/worker.js', import.meta.url), { type: 'module' });
    this.seq = 1;
    this.pending = new Map();
    this.worker.onmessage = (e) => {
      const { id, ok, result, error } = e.data;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error));
    };
  }

  call(type, payload = {}) {
    return new Promise((resolve, reject) => {
      const id = this.seq++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload });
    });
  }
}

const state = {
  lang: detectInitialLang(),
  manifest: null,
  cityId: 'madrid',
  meta: null,
  graphInfo: null,
  mode: 'single', // 'single' | 'race' | 'xray'
  algorithm: 'dijkstra',
  raceLeft: 'dijkstra',
  raceRight: 'ch',
  srcNode: 0,
  dstNode: 0,
  srcCoord: [-3.7035, 40.4169],
  dstCoord: [-3.6883, 40.4530],
  activePresetId: 'sol-bernabeu',
  clickNextPin: 'origin',

  singleResult: null,
  raceResult: null,
  benchmarkRows: [],

  playing: true,
  speed: 1.0,
  progress: 0,
  ribbonProgress: 0,
  lastFrameTs: 0,

  tilt3D: false,
  showAllArcs: false,
  xrayMinRank: 0.75,
};

const worker = new WorkerClient();
const waylensLayer = new WaylensLayer();
let map = null;
let originMarker = null;
let originPinEl = null;
let destMarker = null;
let destPinEl = null;
let meetingMarker = null;
let meetingEl = null;
let landmarkMarkers = [];
let activeRouteCoords = [];
let lastRouteSliceCount = -1;

const $ = (id) => document.getElementById(id);
const tr = (key, vars) => t(state.lang, key, vars);
const formatInt = (n) => fmtInt(state.lang, n);

function resolveAssetUrl(pathStr) {
  const clean = String(pathStr || '').replace(/^\/+/, '');
  return new URL(clean, window.location.href).href;
}

function formatTime(sec) {
  if (!Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m > 0 ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`;
}

function formatDist(meters) {
  if (!Number.isFinite(meters) || meters <= 0) return '—';
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
}

function formatComputeMs(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1.0) return `${Math.round(ms * 1000)} µs`;
  return `${ms.toFixed(1)} ms`;
}

function createPinElement(label, cls) {
  const el = document.createElement('div');
  el.className = `waylens-pin ${cls}`;
  el.textContent = label;
  return el;
}

function applyStaticTranslations() {
  const cityName = state.meta?.name || 'Madrid';
  document.documentElement.lang = state.lang;
  document.title = tr('pageTitle', { city: cityName });

  $('btn-lang').textContent = state.lang === 'es' ? 'EN' : 'ES';
  $('rail-subtitle').textContent = tr('subtitle');
  $('tab-single').textContent = tr('tabSingle');
  $('tab-race').textContent = tr('tabRace');
  $('tab-xray').textContent = tr('tabXray');
  $('route-block-label').textContent = tr('routeInCity', { city: cityName });
  $('btn-swap').title = tr('swapTitle');
  $('btn-random').textContent = tr('random');
  $('btn-random').title = tr('randomTitle');
  $('tech-summary-label').textContent = tr('techSummary');
  $('race-head-label').textContent = tr('raceHead');
  $('race-caption-label').textContent = tr('raceCaption');
  $('race-first-label').textContent = tr('raceFirst');
  $('race-second-label').textContent = tr('raceSecond');
  $('xray-city-label').textContent = tr('xrayHead', { city: cityName });
  $('xray-caption-label').textContent = tr('xrayCaption');
  $('bench-head-label').textContent = tr('benchHead');
  $('bench-hint-label').textContent = tr('benchHint');
  $('toggle-3d').textContent = tr('footer3d');
  $('toggle-all-arcs').textContent = tr('footerArcs');
  $('btn-fit').textContent = tr('footerCenter');
  $('btn-play').title = tr('playTitle');
  $('btn-restart').title = tr('restartTitle');
  $('bar-hint').innerHTML = tr('barHintHtml');

  const collapsed = $('story-rail')?.classList.contains('mobile-collapsed');
  $('btn-mobile-sheet').textContent = collapsed ? tr('mobileGuide') : tr('mobileMap');

  if (originPinEl) originPinEl.textContent = tr('pinOrigin');
  if (destPinEl) destPinEl.textContent = tr('pinDest');
}

function setLanguage(nextLang) {
  state.lang = nextLang === 'es' ? 'es' : 'en';
  saveLang(state.lang);
  const url = new URL(window.location.href);
  url.searchParams.set('lang', state.lang);
  window.history.replaceState({}, '', url);

  applyStaticTranslations();
  if (state.meta) {
    populateRouteSelect();
    renderStoryStep();
    renderBenchmarkBars();
    updateStaticScoreboardMeta();
    syncPlaybackToGpu();
  }
}

function setRouteGeoJson(pathLonLat) {
  activeRouteCoords = [];
  if (pathLonLat && pathLonLat.length >= 4) {
    for (let i = 0; i < pathLonLat.length; i += 2) {
      activeRouteCoords.push([pathLonLat[i], pathLonLat[i + 1]]);
    }
  }
  lastRouteSliceCount = -1;
  updateRouteRevealOnMap(0);
}

function updateRouteRevealOnMap(reveal) {
  const src = map?.getSource('waylens-optimal-route');
  if (!src) return;
  const total = activeRouteCoords.length;
  const count = reveal <= 0.001 || total < 2 ? 0 : Math.max(2, Math.round(total * Math.min(1, reveal)));
  if (count === lastRouteSliceCount) return;
  lastRouteSliceCount = count;
  src.setData({
    type: 'FeatureCollection',
    features:
      count >= 2
        ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: activeRouteCoords.slice(0, count) } }]
        : [],
  });
}

function isMobileViewport() {
  return window.innerWidth <= 768;
}

function fitRouteInViewport(pitchOverride = null) {
  if (!map) return;
  const [lonA, latA] = state.srcCoord;
  const [lonB, latB] = state.dstCoord;
  const sw = [Math.min(lonA, lonB), Math.min(latA, latB)];
  const ne = [Math.max(lonA, lonB), Math.max(latA, latB)];
  const pitch = pitchOverride !== null ? pitchOverride : state.tilt3D ? 42 : 0;

  let padding;
  if (isMobileViewport()) {
    const collapsed = $('story-rail')?.classList.contains('mobile-collapsed');
    const bottomPad = collapsed ? 130 : Math.round(window.innerHeight * 0.48) + 60;
    padding = { top: 82, bottom: bottomPad, left: 36, right: 36 };
  } else {
    padding = { top: 90, bottom: 110, left: 390, right: 85 };
  }

  map.fitBounds([sw, ne], {
    padding,
    maxZoom: 13.6,
    pitch,
    bearing: pitch > 0 ? -10 : 0,
    duration: 550,
  });
}

function setTilt(enabled, animate = true) {
  state.tilt3D = enabled;
  $('toggle-3d').classList.toggle('active', enabled);
  if (map && animate) {
    map.easeTo({ pitch: enabled ? 42 : 0, bearing: enabled ? -10 : 0, duration: 500 });
  }
}

function populateRouteSelect() {
  const sel = $('preset-select');
  sel.innerHTML = '';
  for (const p of state.meta.presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = state.lang === 'en' && p.name_en ? p.name_en : p.name;
    sel.appendChild(opt);
  }
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = tr('customRouteOption');
  sel.appendChild(customOpt);
  sel.value = state.activePresetId || '__custom__';
}

function populateRaceSelects() {
  const left = $('race-left');
  const right = $('race-right');
  left.innerHTML = '';
  right.innerHTML = '';
  for (const id of ALGO_ORDER) {
    const info = getAlgoText(id, state.lang);
    const optL = document.createElement('option');
    optL.value = id;
    optL.textContent = info.shortName;
    left.appendChild(optL);

    const optR = document.createElement('option');
    optR.value = id;
    optR.textContent = info.shortName;
    right.appendChild(optR);
  }
  left.value = state.raceLeft;
  right.value = state.raceRight;
}

function renderStoryStep() {
  const idx = ALGO_ORDER.indexOf(state.algorithm);
  const info = getAlgoText(state.algorithm, state.lang);
  const cityName = state.meta?.name || 'Madrid';

  const pills = $('step-pills');
  pills.innerHTML = '';
  ALGO_ORDER.forEach((id, i) => {
    const m = getAlgoText(id, state.lang);
    const btn = document.createElement('button');
    btn.className = `step-pill ${id === state.algorithm ? 'active' : ''}`;
    btn.style.setProperty('--pill-color', m.color);
    btn.textContent = `${i + 1}`;
    btn.title = `${m.shortName}: ${m.title}`;
    btn.addEventListener('click', () => selectStoryAlgorithm(id));
    pills.appendChild(btn);
  });

  $('step-counter').textContent = `${idx + 1} / ${ALGO_ORDER.length}`;
  $('story-algo-badge').textContent = `${info.fullName} · ${info.year}`;
  $('story-algo-badge').style.color = info.color;
  $('story-title').textContent = info.title;
  $('story-summary').textContent = info.summary.replaceAll('{city}', cityName);
  $('story-takeaway').textContent = info.takeaway.replaceAll('{city}', cityName);

  $('story-legend').innerHTML = info.legend
    .map(
      (item) => `
      <span class="legend-item">
        <span class="legend-swatch ${item.shape || ''}" style="--sw-color: ${item.color}"></span>
        <span>${item.label}</span>
      </span>`,
    )
    .join('');

  $('tech-formula').textContent = info.formula;
  $('tech-note').textContent = info.techNote;

  const prevBtn = $('btn-prev-step');
  const nextBtn = $('btn-next-step');
  prevBtn.textContent = tr('prevStep');
  prevBtn.disabled = idx <= 0;
  if (idx < ALGO_ORDER.length - 1) {
    const nextInfo = getAlgoText(ALGO_ORDER[idx + 1], state.lang);
    nextBtn.disabled = false;
    nextBtn.textContent = tr('nextStep', { algo: nextInfo.shortName });
  } else {
    nextBtn.disabled = false;
    nextBtn.textContent = tr('nextToDuel');
  }
}

function selectStoryAlgorithm(id) {
  state.algorithm = id;
  setTilt(id === 'ch', true);
  if (state.mode !== 'single') {
    setMode('single');
  } else {
    renderStoryStep();
    renderBenchmarkBars();
    runCurrentQuery();
  }
}

function updateLandmarkBeacons(activeIndices = []) {
  const activeSet = new Set(activeIndices);
  const shouldShow =
    (state.mode === 'single' && state.algorithm === 'alt') ||
    (state.mode === 'race' && (state.raceLeft === 'alt' || state.raceRight === 'alt'));

  for (const item of landmarkMarkers) {
    item.el.style.display = shouldShow ? 'block' : 'none';
    item.el.classList.toggle('active', activeSet.has(item.index));
  }
}

function updateMeetingPin(lonLat, visible) {
  if (!meetingMarker || !meetingEl) return;
  if (lonLat && visible) {
    meetingMarker.setLngLat(lonLat);
    meetingEl.style.display = 'block';
  } else {
    meetingEl.style.display = 'none';
  }
}

function renderBenchmarkBars() {
  const box = $('benchmark-bars');
  if (!state.benchmarkRows.length) return;

  const maxNodes = Math.max(...state.benchmarkRows.map((r) => r.nodesSettled), 1);
  const dijkNodes =
    state.benchmarkRows.find((r) => r.algorithm === 'dijkstra')?.nodesSettled || maxNodes;

  box.innerHTML = state.benchmarkRows
    .map((r) => {
      const m = getAlgoText(r.algorithm, state.lang);
      const pct = Math.max(1.5, (r.nodesSettled / maxNodes) * 100);
      const ratio = dijkNodes / Math.max(1, r.nodesSettled);
      const isSelected = state.mode === 'single' && state.algorithm === r.algorithm;
      const ratioText =
        r.algorithm === 'dijkstra' ? tr('benchBase') : tr('benchRatio', { ratio: ratio.toFixed(1) });
      return `
        <div class="bench-row ${isSelected ? 'active' : ''}" data-algo="${r.algorithm}">
          <div class="bench-head">
            <span style="color: ${m.color}; font-weight: 600">${m.step}. ${m.shortName}</span>
            <span class="mono muted">
              <strong style="color: var(--ink)">${formatInt(r.nodesSettled)}</strong> · ${ratioText}
            </span>
          </div>
          <div class="bench-track">
            <div class="bench-fill" style="width: ${pct.toFixed(1)}%; background: ${m.color}"></div>
          </div>
        </div>
      `;
    })
    .join('');

  box.querySelectorAll('.bench-row').forEach((row) => {
    row.addEventListener('click', () => selectStoryAlgorithm(row.dataset.algo));
  });
}

async function runBenchmarkAll() {
  const { rows } = await worker.call('RUN_BENCHMARK', {
    src: state.srcNode,
    dst: state.dstNode,
  });
  state.benchmarkRows = rows;
  renderBenchmarkBars();
  updateStaticScoreboardMeta();
}

function updateStaticScoreboardMeta() {
  const dijkRow = state.benchmarkRows.find((r) => r.algorithm === 'dijkstra');
  const dijkNodes = dijkRow ? dijkRow.nodesSettled : 0;
  const cityName = state.meta?.name || 'Madrid';

  if (state.mode === 'single' && state.singleResult) {
    const r = state.singleResult;
    const m = getAlgoText(r.algorithm, state.lang);
    $('score-title').textContent = tr('scoreLabelSingle', { algo: m.shortName.toUpperCase() });
    $('score-route-time').textContent = formatTime(r.travelTimeSec);
    $('score-route-dist').textContent = formatDist(r.distanceMeters);
    $('score-cpu').textContent = formatComputeMs(r.computeMs);

    const badge = $('score-speedup');
    if (dijkNodes > 0 && r.algorithm !== 'dijkstra') {
      const ratio = dijkNodes / Math.max(1, r.nodesSettled);
      badge.textContent = tr('scoreRatio', { ratio: ratio.toFixed(1) });
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    $('tech-stats').textContent =
      tr('techStats', {
        nodes: formatInt(r.nodesSettled),
        pct: ((r.nodesSettled / state.graphInfo.numNodes) * 100).toFixed(1),
        city: cityName,
        edges: formatInt(r.edgesRelaxed),
        cpu: formatComputeMs(r.computeMs),
      }) + (r.shortcutsUnpacked > 0 ? tr('techShortcuts', { count: r.shortcutsUnpacked }) : '');
  } else if (state.mode === 'race' && state.raceResult) {
    const { left, right } = state.raceResult;
    const mL = getAlgoText(left.algorithm, state.lang);
    const mR = getAlgoText(right.algorithm, state.lang);
    const ratio =
      Math.max(left.nodesSettled, right.nodesSettled) /
      Math.max(1, Math.min(left.nodesSettled, right.nodesSettled));
    $('score-title').textContent = `${mL.shortName} VS ${mR.shortName}`;
    $('score-route-time').textContent = formatTime(left.travelTimeSec);
    $('score-route-dist').textContent = formatDist(left.distanceMeters);
    $('score-cpu').textContent = formatComputeMs(right.computeMs);
    const badge = $('score-speedup');
    badge.textContent = tr('scoreGap', { ratio: ratio.toFixed(1) });
    badge.classList.remove('hidden');

    $('race-summary').innerHTML = [left, right]
      .map((r) => {
        const m = getAlgoText(r.algorithm, state.lang);
        return `
          <div class="race-stat-box" style="--card-color: ${m.color}">
            <span>${m.shortName}</span>
            <strong style="color: ${m.color}">${formatInt(r.nodesSettled)}</strong>
            <span>${tr('raceUnit', { cpu: formatComputeMs(r.computeMs) })}</span>
          </div>
        `;
      })
      .join('');
  } else if (state.mode === 'xray') {
    $('score-title').textContent = tr('scoreXrayTitle', { city: cityName.toUpperCase() });
    $('score-nodes').textContent = `Top ${Math.round((1 - state.xrayMinRank) * 100)}%`;
    $('score-speedup').classList.add('hidden');
    $('score-route-time').textContent = tr('scoreNodesUnit', { n: formatInt(state.graphInfo.numNodes) });
    $('score-route-dist').textContent = tr('scoreShortcutsUnit', { n: formatInt(state.meta.stats.shortcuts) });
    $('score-cpu').textContent = 'CH';
  }
}

async function refreshXray() {
  const ratio = state.xrayMinRank;
  $('xray-rank-val').textContent = `TOP ${Math.round((1 - ratio) * 100)}%`;
  const xray = await worker.call('GET_XRAY', { minRankRatio: ratio });
  waylensLayer.setXrayGeometry(xray.roadBuffer, xray.roadEdgeCount, xray.arcBuffer, xray.arcCount);
  waylensLayer.setXrayEnabled(true);
  updateStaticScoreboardMeta();
}

async function runCurrentQuery() {
  if (!state.graphInfo) return;

  if (state.mode === 'xray') {
    waylensLayer.setSlotTrace(0, null);
    waylensLayer.setSlotTrace(1, null);
    setRouteGeoJson(null);
    updateLandmarkBeacons([]);
    updateMeetingPin(null, false);
    await refreshXray();
    syncPlaybackToGpu();
    return;
  }

  waylensLayer.setXrayEnabled(false);

  if (state.mode === 'single') {
    const res = await worker.call('RUN_SINGLE', {
      algorithm: state.algorithm,
      src: state.srcNode,
      dst: state.dstNode,
    });
    state.singleResult = res;
    state.raceResult = null;
    waylensLayer.setSlotTrace(0, res, 0.92);
    waylensLayer.setSlotTrace(1, null);
    setRouteGeoJson(res.pathLonLat);
    updateLandmarkBeacons(Array.from(res.activeLandmarks));
    updateMeetingPin(res.meetingLonLat, false);
  } else {
    const res = await worker.call('RUN_RACE', {
      leftAlgo: state.raceLeft,
      rightAlgo: state.raceRight,
      src: state.srcNode,
      dst: state.dstNode,
    });
    state.raceResult = res;
    state.singleResult = null;
    waylensLayer.setSlotTrace(0, res.left, 0.72);
    waylensLayer.setSlotTrace(1, res.right, 0.98);
    setRouteGeoJson(res.right.pathLonLat);
    const activeLm = [
      ...Array.from(res.left.activeLandmarks),
      ...Array.from(res.right.activeLandmarks),
    ];
    updateLandmarkBeacons(activeLm);
    updateMeetingPin(res.right.meetingLonLat || res.left.meetingLonLat, false);
  }

  state.progress = 0;
  state.ribbonProgress = 0;
  state.playing = true;
  $('btn-play').textContent = '❚❚';
  updateStaticScoreboardMeta();
  syncPlaybackToGpu();
}

function getTimelineMaxStep() {
  if (state.mode === 'single' && state.singleResult) {
    return Math.max(1, state.singleResult.maxStep);
  }
  if (state.mode === 'race' && state.raceResult) {
    return Math.max(1, state.raceResult.left.maxStep, state.raceResult.right.maxStep);
  }
  return 1;
}

function syncPlaybackToGpu() {
  const maxStep = getTimelineMaxStep();
  const globalStep = state.progress * maxStep;

  if (state.mode === 'single' && state.singleResult) {
    const r = state.singleResult;
    const m = getAlgoText(r.algorithm, state.lang);
    const s0 = Math.min(r.maxStep, globalStep);
    const done = state.progress >= 0.999;
    const reveal = done ? Math.max(0.05, state.ribbonProgress) : 0;
    waylensLayer.setPlaybackState(s0, 0, 0);
    updateRouteRevealOnMap(reveal);
    updateMeetingPin(r.meetingLonLat, done);

    $('score-nodes').textContent = formatInt(s0);
    $('scrub-label-left').textContent = tr('scrubSingle', {
      algo: m.shortName,
      cur: formatInt(s0),
      max: formatInt(r.maxStep),
    });
    $('scrub-label-right').textContent = done ? tr('scrubDone') : tr('scrubSearching');
  } else if (state.mode === 'race' && state.raceResult) {
    const { left, right } = state.raceResult;
    const mL = getAlgoText(left.algorithm, state.lang);
    const mR = getAlgoText(right.algorithm, state.lang);
    const sL = Math.min(left.maxStep, globalStep);
    const sR = Math.min(right.maxStep, globalStep);
    const anyDone = sL >= left.maxStep || sR >= right.maxStep;
    const reveal = anyDone ? Math.max(0.15, state.ribbonProgress) : 0;
    waylensLayer.setPlaybackState(sL, sR, 0);
    updateRouteRevealOnMap(reveal);
    updateMeetingPin(right.meetingLonLat || left.meetingLonLat, anyDone);

    $('score-nodes').textContent = `${formatInt(sL)} vs ${formatInt(sR)}`;
    const lDone = sL >= left.maxStep ? ' ✓' : '';
    const rDone = sR >= right.maxStep ? ' ✓' : '';
    $('scrub-label-left').textContent = `${mL.shortName}: ${formatInt(sL)}${lDone}`;
    $('scrub-label-right').textContent = `${mR.shortName}: ${formatInt(sR)}${rDone}`;
  } else {
    $('scrub-label-left').textContent = tr('scrubXrayLeft');
    $('scrub-label-right').textContent = tr('scrubXrayRight');
  }

  $('timeline-scrubber').value = String(Math.round(state.progress * 1000));
}

function animationLoop(ts) {
  if (!state.lastFrameTs) state.lastFrameTs = ts;
  const dt = Math.min(0.05, (ts - state.lastFrameTs) / 1000);
  state.lastFrameTs = ts;

  if (state.mode !== 'xray' && state.playing) {
    const stepDelta = (dt / 4.4) * state.speed;
    if (state.progress < 1.0) {
      state.progress = Math.min(1.0, state.progress + stepDelta);
    } else if (state.ribbonProgress < 1.0) {
      state.ribbonProgress = Math.min(1.0, state.ribbonProgress + dt * 1.6);
    }
    if (state.mode === 'race' && state.raceResult) {
      const maxS = getTimelineMaxStep();
      const curS = state.progress * maxS;
      if (curS >= Math.min(state.raceResult.left.maxStep, state.raceResult.right.maxStep)) {
        state.ribbonProgress = Math.min(1.0, state.ribbonProgress + dt * 1.4);
      }
    }
    syncPlaybackToGpu();
  }

  requestAnimationFrame(animationLoop);
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  $('section-single').classList.toggle('hidden', mode !== 'single');
  $('section-race').classList.toggle('hidden', mode !== 'race');
  $('section-xray').classList.toggle('hidden', mode !== 'xray');

  if (mode === 'xray') {
    setTilt(true, true);
  } else if (mode === 'race') {
    setTilt(state.raceLeft === 'ch' || state.raceRight === 'ch', true);
  } else {
    setTilt(state.algorithm === 'ch', true);
  }

  renderStoryStep();
  renderBenchmarkBars();
  runCurrentQuery();
}

async function applyPreset(preset) {
  state.activePresetId = preset.id;
  state.srcNode = preset.fromNode;
  state.dstNode = preset.toNode;
  state.srcCoord = preset.from;
  state.dstCoord = preset.to;
  originMarker.setLngLat(preset.from);
  destMarker.setLngLat(preset.to);
  $('preset-select').value = preset.id;
  fitRouteInViewport();
  await runBenchmarkAll();
  if (state.mode === 'xray') setMode('single');
  else await runCurrentQuery();
}

async function setEndpointFromLngLat(which, lngLat) {
  const snapped = await worker.call('SNAP_NODE', { lon: lngLat.lng, lat: lngLat.lat });
  state.activePresetId = null;
  $('preset-select').value = '__custom__';
  if (which === 'origin') {
    state.srcNode = snapped.node;
    state.srcCoord = [snapped.lon, snapped.lat];
    originMarker.setLngLat(state.srcCoord);
  } else {
    state.dstNode = snapped.node;
    state.dstCoord = [snapped.lon, snapped.lat];
    destMarker.setLngLat(state.dstCoord);
  }
  await runBenchmarkAll();
  if (state.mode !== 'xray') await runCurrentQuery();
}

async function pickRandomRoute() {
  const [minLon, minLat, maxLon, maxLat] = state.graphInfo.bbox;
  const padLon = (maxLon - minLon) * 0.16;
  const padLat = (maxLat - minLat) * 0.16;
  const randIn = (a, b) => a + Math.random() * (b - a);
  const a = await worker.call('SNAP_NODE', {
    lon: randIn(minLon + padLon, maxLon - padLon),
    lat: randIn(minLat + padLat, maxLat - padLat),
  });
  const b = await worker.call('SNAP_NODE', {
    lon: randIn(minLon + padLon, maxLon - padLon),
    lat: randIn(minLat + padLat, maxLat - padLat),
  });
  state.activePresetId = null;
  $('preset-select').value = '__custom__';
  state.srcNode = a.node;
  state.dstNode = b.node;
  state.srcCoord = [a.lon, a.lat];
  state.dstCoord = [b.lon, b.lat];
  originMarker.setLngLat(state.srcCoord);
  destMarker.setLngLat(state.dstCoord);
  fitRouteInViewport();
  await runBenchmarkAll();
  if (state.mode === 'xray') setMode('single');
  else await runCurrentQuery();
}

function populateCitySelect() {
  const sel = $('city-select');
  sel.innerHTML = '';
  for (const c of state.manifest.cities) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.name;
    sel.appendChild(opt);
  }
  sel.value = state.cityId;
}

async function loadCity(cityId, isInitial = false) {
  const entry =
    state.manifest.cities.find((c) => c.id === cityId) || state.manifest.cities[0];
  state.cityId = entry.id;
  $('city-select').value = entry.id;

  const metaResp = await fetch(resolveAssetUrl(entry.metaUrl));
  if (!metaResp.ok) throw new Error(`Missing ${entry.metaUrl}`);
  state.meta = await metaResp.json();

  if (isInitial) {
    $('loading-status').textContent = tr('loadingCity', {
      city: state.meta.name,
      mb: (state.meta.stats.gzipBytes / 1e6).toFixed(1),
    });
  }
  state.graphInfo = await worker.call('LOAD_GRAPH', { url: resolveAssetUrl(state.meta.graphUrl) });

  applyStaticTranslations();

  for (const item of landmarkMarkers) item.marker.remove();
  landmarkMarkers = state.graphInfo.landmarks.map((lm) => {
    const el = document.createElement('div');
    el.className = 'landmark-beacon';
    el.style.display = 'none';
    const marker = new maplibregl.Marker({ element: el }).setLngLat([lm.lon, lm.lat]).addTo(map);
    return { index: lm.index, el, marker };
  });

  const startPreset =
    state.meta.presets.find((p) => p.id === 'sol-bernabeu') || state.meta.presets[0];

  state.activePresetId = startPreset.id;
  state.srcNode = startPreset.fromNode;
  state.dstNode = startPreset.toNode;
  state.srcCoord = startPreset.from;
  state.dstCoord = startPreset.to;
  originMarker.setLngLat(startPreset.from);
  destMarker.setLngLat(startPreset.to);

  populateRouteSelect();
  renderStoryStep();
  fitRouteInViewport(state.mode === 'xray' || state.algorithm === 'ch' ? 42 : 0);

  await runBenchmarkAll();
  await runCurrentQuery();
}

function wireEvents() {
  $('btn-lang').addEventListener('click', () => {
    setLanguage(state.lang === 'es' ? 'en' : 'es');
  });

  $('city-select').addEventListener('change', async (e) => {
    const nextId = e.target.value;
    const url = new URL(window.location.href);
    url.searchParams.set('city', nextId);
    window.history.replaceState({}, '', url);
    await loadCity(nextId, false);
  });

  $('btn-mobile-sheet').addEventListener('click', () => {
    const rail = $('story-rail');
    const collapsed = rail.classList.toggle('mobile-collapsed');
    document.body.classList.toggle('sheet-collapsed', collapsed);
    const btn = $('btn-mobile-sheet');
    btn.textContent = collapsed ? tr('mobileGuide') : tr('mobileMap');
    btn.setAttribute('aria-expanded', String(!collapsed));
    fitRouteInViewport();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => fitRouteInViewport(), 180);
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  $('preset-select').addEventListener('change', (e) => {
    const p = state.meta.presets.find((item) => item.id === e.target.value);
    if (p) applyPreset(p);
  });

  $('btn-prev-step').addEventListener('click', () => {
    const idx = ALGO_ORDER.indexOf(state.algorithm);
    if (idx > 0) selectStoryAlgorithm(ALGO_ORDER[idx - 1]);
  });

  $('btn-next-step').addEventListener('click', () => {
    const idx = ALGO_ORDER.indexOf(state.algorithm);
    if (idx < ALGO_ORDER.length - 1) {
      selectStoryAlgorithm(ALGO_ORDER[idx + 1]);
    } else {
      state.raceLeft = 'dijkstra';
      state.raceRight = 'ch';
      $('race-left').value = 'dijkstra';
      $('race-right').value = 'ch';
      setMode('race');
    }
  });

  $('race-left').addEventListener('change', (e) => {
    state.raceLeft = e.target.value;
    setTilt(state.raceLeft === 'ch' || state.raceRight === 'ch', true);
    runCurrentQuery();
  });

  $('race-right').addEventListener('change', (e) => {
    state.raceRight = e.target.value;
    setTilt(state.raceLeft === 'ch' || state.raceRight === 'ch', true);
    runCurrentQuery();
  });

  document.querySelectorAll('[data-duel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [l, r] = btn.dataset.duel.split(',');
      state.raceLeft = l;
      state.raceRight = r;
      $('race-left').value = l;
      $('race-right').value = r;
      setTilt(l === 'ch' || r === 'ch', true);
      runCurrentQuery();
    });
  });

  $('xray-slider').addEventListener('input', (e) => {
    state.xrayMinRank = Number(e.target.value) / 100;
    refreshXray();
  });

  $('btn-swap').addEventListener('click', async () => {
    [state.srcNode, state.dstNode] = [state.dstNode, state.srcNode];
    [state.srcCoord, state.dstCoord] = [state.dstCoord, state.srcCoord];
    originMarker.setLngLat(state.srcCoord);
    destMarker.setLngLat(state.dstCoord);
    state.activePresetId = null;
    $('preset-select').value = '__custom__';
    await runBenchmarkAll();
    if (state.mode !== 'xray') await runCurrentQuery();
  });

  $('btn-random').addEventListener('click', pickRandomRoute);
  $('btn-fit').addEventListener('click', () => fitRouteInViewport());
  $('toggle-3d').addEventListener('click', () => setTilt(!state.tilt3D, true));

  $('toggle-all-arcs').addEventListener('click', (e) => {
    state.showAllArcs = !state.showAllArcs;
    e.currentTarget.classList.toggle('active', state.showAllArcs);
    waylensLayer.setShowAllExploredArcs(state.showAllArcs);
  });

  $('btn-play').addEventListener('click', () => {
    if (state.progress >= 1.0) {
      state.progress = 0;
      state.ribbonProgress = 0;
      state.playing = true;
    } else {
      state.playing = !state.playing;
    }
    $('btn-play').textContent = state.playing ? '❚❚' : '▶';
  });

  $('btn-restart').addEventListener('click', () => {
    state.progress = 0;
    state.ribbonProgress = 0;
    state.playing = true;
    $('btn-play').textContent = '❚❚';
    syncPlaybackToGpu();
  });

  document.querySelectorAll('.rate-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.speed = Number(btn.dataset.speed);
      document.querySelectorAll('.rate-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  $('timeline-scrubber').addEventListener('input', (e) => {
    state.playing = false;
    $('btn-play').textContent = '▶';
    state.progress = Number(e.target.value) / 1000;
    state.ribbonProgress = state.progress >= 0.995 ? 1.0 : 0;
    syncPlaybackToGpu();
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      $('btn-play').click();
    } else if (e.key === 'r' || e.key === 'R') {
      pickRandomRoute();
    } else if (e.key === 'ArrowRight' && state.mode === 'single') {
      $('btn-next-step').click();
    } else if (e.key === 'ArrowLeft' && state.mode === 'single') {
      $('btn-prev-step').click();
    } else if (e.key >= '1' && e.key <= '5') {
      selectStoryAlgorithm(ALGO_ORDER[Number(e.key) - 1]);
    }
  });
}

async function init() {
  try {
    applyStaticTranslations();
    $('loading-status').textContent = tr('loadingDefault');

    const manifestResp = await fetch(resolveAssetUrl('data/cities.json'));
    if (!manifestResp.ok) throw new Error('Missing data/cities.json');
    state.manifest = await manifestResp.json();

    const params = new URLSearchParams(window.location.search);
    const requestedCity = params.get('city');
    const initialCityId =
      (requestedCity && state.manifest.cities.some((c) => c.id === requestedCity)
        ? requestedCity
        : state.manifest.defaultCity) || state.manifest.cities[0].id;

    populateCitySelect();

    map = new maplibregl.Map({
      container: 'map',
      style: OPENFREEMAP_DARK_STYLE,
      center: [-3.696, 40.434],
      zoom: 12.6,
      pitch: 0,
      bearing: 0,
      antialias: true,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

    await new Promise((resolve) => map.on('load', resolve));
    map.addLayer(waylensLayer);
    map.addSource('waylens-optimal-route', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    map.addLayer({
      id: 'waylens-route-halo',
      type: 'line',
      source: 'waylens-optimal-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#e85d2a', 'line-width': 7.5, 'line-opacity': 0.32, 'line-blur': 3 },
    });
    map.addLayer({
      id: 'waylens-route-core',
      type: 'line',
      source: 'waylens-optimal-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#fff6e0', 'line-width': 2.8, 'line-opacity': 0.98 },
    });

    originPinEl = createPinElement(tr('pinOrigin'), 'origin');
    originMarker = new maplibregl.Marker({ element: originPinEl, draggable: true })
      .setLngLat([-3.7035, 40.4169])
      .addTo(map);
    originMarker.on('dragend', () => setEndpointFromLngLat('origin', originMarker.getLngLat()));

    destPinEl = createPinElement(tr('pinDest'), 'dest');
    destMarker = new maplibregl.Marker({ element: destPinEl, draggable: true })
      .setLngLat([-3.6883, 40.4530])
      .addTo(map);
    destMarker.on('dragend', () => setEndpointFromLngLat('dest', destMarker.getLngLat()));

    meetingEl = document.createElement('div');
    meetingEl.className = 'meeting-pin';
    meetingEl.style.display = 'none';
    meetingMarker = new maplibregl.Marker({ element: meetingEl })
      .setLngLat([-3.7035, 40.4169])
      .addTo(map);

    map.on('click', (e) => {
      const which = state.clickNextPin;
      state.clickNextPin = which === 'origin' ? 'dest' : 'origin';
      setEndpointFromLngLat(which, e.lngLat);
    });

    state.mode = 'single';
    state.algorithm = 'dijkstra';
    populateRaceSelects();
    wireEvents();

    await loadCity(initialCityId, true);

    const overlay = $('loading-overlay');
    overlay.classList.add('fade-out');
    setTimeout(() => overlay.remove(), 350);

    requestAnimationFrame(animationLoop);
  } catch (err) {
    $('loading-status').textContent = `Error: ${err.message}`;
    console.error(err);
  }
}

init();
