/**
 * Dedicated Web Worker hosting the Waylens binary graph and all 5 routing engines.
 * Keeps the main UI thread locked at 60 FPS and transfers GPU vertex buffers zero-copy.
 */

import {
  extractChXrayGeometry,
  maybeDecompressGzip,
  parseWlGraph,
  snapToNearestNode,
} from './graph.js';
import { ALGORITHMS, RoutingScratch, runAlgorithm } from './algorithms.js';

let graph = null;
let scratch = null;

function serializeResultForTransfer(res, transferList) {
  transferList.push(res.pathNodes.buffer);
  transferList.push(res.pathCoords.buffer);
  transferList.push(res.exploredBuffer.buffer);
  transferList.push(res.shortcutArcs.buffer);
  transferList.push(res.activeLandmarks.buffer);
  return res;
}

function buildPathLonLat(g, pathNodes) {
  const out = new Float32Array(pathNodes.length * 2);
  for (let i = 0; i < pathNodes.length; i++) {
    const u = pathNodes[i];
    out[i * 2] = g.nodeLon[u];
    out[i * 2 + 1] = g.nodeLat[u];
  }
  return out;
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;
  try {
    if (type === 'LOAD_GRAPH') {
      const resp = await fetch(payload.url);
      if (!resp.ok) throw new Error(`Failed to fetch ${payload.url}: ${resp.status}`);
      const rawBuf = await resp.arrayBuffer();
      const buf = await maybeDecompressGzip(rawBuf);
      graph = parseWlGraph(buf);
      scratch = new RoutingScratch(graph.numNodes);

      // Prepare landmark coordinates for ALT visual beacons
      const landmarks = [];
      for (let k = 0; k < graph.numLandmarks; k++) {
        const node = graph.landmarkNodes[k];
        landmarks.push({
          index: k,
          node,
          lon: graph.nodeLon[node],
          lat: graph.nodeLat[node],
        });
      }

      self.postMessage({
        id,
        ok: true,
        result: {
          numNodes: graph.numNodes,
          numEdges: graph.numEdges,
          numChFwdEdges: graph.numChFwdEdges,
          numChBwdEdges: graph.numChBwdEdges,
          numLandmarks: graph.numLandmarks,
          maxRank: graph.maxRank,
          maxSpeedKph: Math.round(graph.maxSpeedMps * 3.6),
          bbox: graph.bbox,
          landmarks,
        },
      });
      return;
    }

    if (!graph) throw new Error('Graph not loaded yet.');

    if (type === 'SNAP_NODE') {
      const node = snapToNearestNode(graph, payload.lon, payload.lat);
      self.postMessage({
        id,
        ok: true,
        result: {
          node,
          lon: graph.nodeLon[node],
          lat: graph.nodeLat[node],
          rank: graph.nodeRank[node],
        },
      });
      return;
    }

    if (type === 'RUN_SINGLE') {
      const { algorithm, src, dst } = payload;
      // Measure pure compute speed without trace overhead first for honest microsecond metrics
      const pure = runAlgorithm(algorithm, graph, scratch, src, dst, false);
      const traced = runAlgorithm(algorithm, graph, scratch, src, dst, true);
      traced.computeMs = pure.computeMs;
      traced.pathLonLat = buildPathLonLat(graph, traced.pathNodes);
      const transfer = [];
      serializeResultForTransfer(traced, transfer);
      transfer.push(traced.pathLonLat.buffer);
      self.postMessage({ id, ok: true, result: traced }, transfer);
      return;
    }

    if (type === 'RUN_RACE') {
      const { leftAlgo, rightAlgo, src, dst } = payload;
      const pureL = runAlgorithm(leftAlgo, graph, scratch, src, dst, false);
      const pureR = runAlgorithm(rightAlgo, graph, scratch, src, dst, false);
      const left = runAlgorithm(leftAlgo, graph, scratch, src, dst, true);
      const right = runAlgorithm(rightAlgo, graph, scratch, src, dst, true);
      left.computeMs = pureL.computeMs;
      right.computeMs = pureR.computeMs;
      left.pathLonLat = buildPathLonLat(graph, left.pathNodes);
      right.pathLonLat = buildPathLonLat(graph, right.pathNodes);
      const transfer = [];
      serializeResultForTransfer(left, transfer);
      serializeResultForTransfer(right, transfer);
      transfer.push(left.pathLonLat.buffer, right.pathLonLat.buffer);
      self.postMessage({ id, ok: true, result: { left, right } }, transfer);
      return;
    }

    if (type === 'RUN_BENCHMARK') {
      const { src, dst } = payload;
      const names = Object.keys(ALGORITHMS);
      const rows = [];
      for (const name of names) {
        // Warm up + take median of 3 runs for stable timing on fast algorithms (CH!)
        const times = [];
        let last = null;
        const repeats = name === 'ch' ? 9 : 3;
        for (let i = 0; i < repeats; i++) {
          last = runAlgorithm(name, graph, scratch, src, dst, false);
          times.push(last.computeMs);
        }
        times.sort((a, b) => a - b);
        rows.push({
          algorithm: name,
          found: last.found,
          travelTimeSec: last.travelTimeSec,
          distanceMeters: last.distanceMeters,
          computeMs: times[Math.floor(times.length / 2)],
          nodesSettled: last.nodesSettled,
          edgesRelaxed: last.edgesRelaxed,
          shortcutsUnpacked: last.shortcutsUnpacked,
        });
      }
      self.postMessage({ id, ok: true, result: { rows } });
      return;
    }

    if (type === 'GET_XRAY') {
      const minRankRatio = payload?.minRankRatio ?? 0.72;
      const xray = extractChXrayGeometry(graph, minRankRatio);
      const transfer = [xray.roadBuffer.buffer, xray.arcBuffer.buffer];
      self.postMessage({ id, ok: true, result: xray }, transfer);
      return;
    }

    throw new Error(`Unknown worker message type: ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
