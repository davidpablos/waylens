/**
 * Dedicated Web Worker backed by Rust -> WebAssembly (`waylens-core` + `waylens-wasm`).
 * Keeps the UI thread locked at 60 FPS and transfers GPU buffers zero-copy.
 */

import initWasm, { WaylensEngine } from '../wasm/waylens_wasm.js';

let wasmReady = false;
let engine = null;

async function ensureWasm() {
  if (!wasmReady) {
    await initWasm();
    wasmReady = true;
  }
}

function extractRouteResult(out, computeMs, transferList) {
  const pathNodes = out.path_nodes();
  const pathCoords = out.path_coords();
  const pathLonLat = out.path_lon_lat();
  const exploredBuffer = out.explored_buffer();
  const shortcutArcs = out.shortcut_arcs();
  const activeLandmarks = out.active_landmarks();
  const meetArr = out.meeting_lon_lat();

  const res = {
    algorithm: out.algorithm(),
    found: out.found(),
    travelTimeSec: out.travel_time_sec(),
    distanceMeters: out.distance_meters(),
    computeMs,
    nodesSettled: out.nodes_settled(),
    edgesRelaxed: out.edges_relaxed(),
    shortcutsUnpacked: out.shortcuts_unpacked(),
    maxStep: out.max_step(),
    pathNodes,
    pathCoords,
    pathLonLat,
    exploredBuffer,
    exploredEdgeCount: out.explored_edge_count(),
    shortcutArcs,
    shortcutArcCount: out.shortcut_arc_count(),
    activeLandmarks,
    meetingLonLat: meetArr.length === 2 ? [meetArr[0], meetArr[1]] : null,
  };

  out.free();

  transferList.push(
    pathNodes.buffer,
    pathCoords.buffer,
    pathLonLat.buffer,
    exploredBuffer.buffer,
    shortcutArcs.buffer,
    activeLandmarks.buffer,
  );
  return res;
}

function runTimed(algorithm, src, dst, recordTrace) {
  const t0 = performance.now();
  const out = engine.run_query(algorithm, src, dst, recordTrace);
  const ms = performance.now() - t0;
  return { out, ms };
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;
  try {
    await ensureWasm();

    if (type === 'LOAD_GRAPH') {
      const resp = await fetch(payload.url);
      if (!resp.ok) throw new Error(`Failed to fetch ${payload.url}: ${resp.status}`);
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (engine) {
        engine.free();
        engine = null;
      }
      // Rust/WASM decompresses .wlgraph.gz and parses CSR directly!
      engine = new WaylensEngine(bytes);
      const info = JSON.parse(engine.graph_info_json());
      self.postMessage({ id, ok: true, result: info });
      return;
    }

    if (!engine) throw new Error('WASM graph engine not loaded yet.');

    if (type === 'SNAP_NODE') {
      const snap = JSON.parse(engine.snap_node_json(payload.lon, payload.lat));
      self.postMessage({ id, ok: true, result: snap });
      return;
    }

    if (type === 'RUN_SINGLE') {
      const { algorithm, src, dst } = payload;
      const pure = runTimed(algorithm, src, dst, false);
      pure.out.free();
      const traced = runTimed(algorithm, src, dst, true);
      const transfer = [];
      const result = extractRouteResult(traced.out, pure.ms, transfer);
      self.postMessage({ id, ok: true, result }, transfer);
      return;
    }

    if (type === 'RUN_RACE') {
      const { leftAlgo, rightAlgo, src, dst } = payload;
      const pureL = runTimed(leftAlgo, src, dst, false);
      pureL.out.free();
      const pureR = runTimed(rightAlgo, src, dst, false);
      pureR.out.free();

      const tracedL = runTimed(leftAlgo, src, dst, true);
      const tracedR = runTimed(rightAlgo, src, dst, true);
      const transfer = [];
      const left = extractRouteResult(tracedL.out, pureL.ms, transfer);
      const right = extractRouteResult(tracedR.out, pureR.ms, transfer);
      self.postMessage({ id, ok: true, result: { left, right } }, transfer);
      return;
    }

    if (type === 'RUN_BENCHMARK') {
      const { src, dst } = payload;
      const names = ['dijkstra', 'astar', 'bi_astar', 'alt', 'ch'];
      const rows = [];
      for (const name of names) {
        const repeats = name === 'ch' ? 11 : 5;
        const times = [];
        let stats = null;
        for (let i = 0; i < repeats; i++) {
          const { out, ms } = runTimed(name, src, dst, false);
          times.push(ms);
          if (i === repeats - 1) {
            stats = {
              algorithm: out.algorithm(),
              found: out.found(),
              travelTimeSec: out.travel_time_sec(),
              distanceMeters: out.distance_meters(),
              nodesSettled: out.nodes_settled(),
              edgesRelaxed: out.edges_relaxed(),
              shortcutsUnpacked: out.shortcuts_unpacked(),
            };
          }
          out.free();
        }
        times.sort((a, b) => a - b);
        rows.push({ ...stats, computeMs: times[Math.floor(times.length / 2)] });
      }
      self.postMessage({ id, ok: true, result: { rows } });
      return;
    }

    if (type === 'GET_XRAY') {
      const ratio = payload?.minRankRatio ?? 0.75;
      const xray = engine.get_xray(ratio);
      const roadBuffer = xray.road_buffer();
      const arcBuffer = xray.arc_buffer();
      const result = {
        roadBuffer,
        roadEdgeCount: xray.road_edge_count(),
        arcBuffer,
        arcCount: xray.arc_count(),
      };
      xray.free();
      self.postMessage({ id, ok: true, result }, [roadBuffer.buffer, arcBuffer.buffer]);
      return;
    }

    throw new Error(`Unknown worker message type: ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
