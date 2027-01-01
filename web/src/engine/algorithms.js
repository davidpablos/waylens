/**
 * Five exact shortest-path routing engines on real directed road networks:
 *   1. Dijkstra (1959)
 *   2. A* with admissible Haversine speed heuristic (1968)
 *   3. Bidirectional A* with consistent average potential (Goldberg & Harrelson)
 *   4. ALT (A* + Landmarks + Triangle Inequality on directed graphs)
 *   5. Contraction Hierarchies (Geisberger et al. 2008) with recursive shortcut unpacking
 *
 * Every engine can run in two modes:
 *   - recordTrace = true  -> records GPU-ready explored edges & 3D shortcut arcs for 60 FPS playback
 *   - recordTrace = false -> pure zero-overhead compute benchmark (microsecond-accurate)
 */

import { MinHeap } from './heap.js';
import { haversineMeters } from './graph.js';

const INF = 1e30;

/**
 * Reusable scratch buffers per graph size so repeated queries allocate almost nothing
 * (critical so Contraction Hierarchies runs in sub-millisecond time without O(N) clears!).
 */
export class RoutingScratch {
  constructor(numNodes) {
    this.n = numNodes;
    this.distF = new Float64Array(numNodes);
    this.distB = new Float64Array(numNodes);
    this.prevF = new Int32Array(numNodes);
    this.prevB = new Int32Array(numNodes);
    this.prevEdgeF = new Int32Array(numNodes);
    this.prevEdgeB = new Int32Array(numNodes);
    this.stampF = new Uint32Array(numNodes);
    this.stampB = new Uint32Array(numNodes);
    this.curStamp = 1;
    this.heapF = new MinHeap(2048);
    this.heapB = new MinHeap(2048);
  }

  nextStamp() {
    this.curStamp++;
    if (this.curStamp >= 0xfffffff0) {
      this.stampF.fill(0);
      this.stampB.fill(0);
      this.curStamp = 1;
    }
    return this.curStamp;
  }
}

class TraceRecorder {
  constructor(initialEdgeCap = 8192) {
    this.cap = initialEdgeCap;
    // 2 vertices * 5 floats per edge: [x1, y1, step, costNorm, side, x2, y2, step, costNorm, side]
    this.buf = new Float32Array(this.cap * 10);
    this.count = 0;
  }

  addEdge(x1, y1, x2, y2, step, costVal, side) {
    if (this.count >= this.cap) {
      const nextCap = this.cap * 2;
      const nextBuf = new Float32Array(nextCap * 10);
      nextBuf.set(this.buf);
      this.buf = nextBuf;
      this.cap = nextCap;
    }
    let p = this.count * 10;
    const b = this.buf;
    b[p++] = x1;
    b[p++] = y1;
    b[p++] = step;
    b[p++] = costVal;
    b[p++] = side;
    b[p++] = x2;
    b[p++] = y2;
    b[p++] = step;
    b[p++] = costVal;
    b[p++] = side;
    this.count++;
  }

  finish(maxCost) {
    const inv = maxCost > 0 ? 1.0 / maxCost : 1.0;
    const out = this.buf.slice(0, this.count * 10);
    for (let i = 0; i < this.count; i++) {
      const base = i * 10;
      const c = Math.min(1.0, out[base + 3] * inv);
      out[base + 3] = c;
      out[base + 8] = c;
    }
    return { buffer: out, count: this.count };
  }
}

class ArcRecorder {
  constructor(initialCap = 256) {
    this.cap = initialCap;
    // 8 floats per arc: [x1, y1, x2, y2, step, isWinning, rankNorm, side]
    this.buf = new Float32Array(this.cap * 8);
    this.count = 0;
  }

  addArc(x1, y1, x2, y2, step, isWinning, rankNorm, side) {
    if (this.count >= this.cap) {
      const nextCap = this.cap * 2;
      const nextBuf = new Float32Array(nextCap * 8);
      nextBuf.set(this.buf);
      this.buf = nextBuf;
      this.cap = nextCap;
    }
    let p = this.count * 8;
    const b = this.buf;
    b[p++] = x1;
    b[p++] = y1;
    b[p++] = x2;
    b[p++] = y2;
    b[p++] = step;
    b[p++] = isWinning;
    b[p++] = rankNorm;
    b[p++] = side;
    this.count++;
  }

  finish() {
    return { buffer: this.buf.slice(0, this.count * 8), count: this.count };
  }
}

function computePathDistanceMeters(graph, pathNodes) {
  const { fwdOffsets, fwdTo, fwdLength } = graph;
  let totalMeters = 0;
  for (let i = 0; i + 1 < pathNodes.length; i++) {
    const u = pathNodes[i];
    const v = pathNodes[i + 1];
    const start = fwdOffsets[u];
    const end = fwdOffsets[u + 1];
    for (let e = start; e < end; e++) {
      if (fwdTo[e] === v) {
        totalMeters += fwdLength[e];
        break;
      }
    }
  }
  return totalMeters;
}

function buildPathCoords(graph, pathNodes) {
  const coords = new Float32Array(pathNodes.length * 2);
  const { nodeMercX, nodeMercY } = graph;
  for (let i = 0; i < pathNodes.length; i++) {
    const u = pathNodes[i];
    coords[i * 2] = nodeMercX[u];
    coords[i * 2 + 1] = nodeMercY[u];
  }
  return coords;
}

function reconstructForwardPath(prevF, src, dst) {
  const rev = [];
  let cur = dst;
  let guard = 0;
  while (cur !== -1 && guard <= prevF.length) {
    rev.push(cur);
    if (cur === src) break;
    cur = prevF[cur];
    guard++;
  }
  rev.reverse();
  return Uint32Array.from(rev);
}

function reconstructBidirPath(prevF, prevB, src, dst, meet) {
  const left = [];
  let cur = meet;
  let guard = 0;
  while (cur !== -1 && guard <= prevF.length) {
    left.push(cur);
    if (cur === src) break;
    cur = prevF[cur];
    guard++;
  }
  left.reverse();

  cur = prevB[meet];
  guard = 0;
  while (cur !== -1 && guard <= prevB.length) {
    left.push(cur);
    if (cur === dst) break;
    cur = prevB[cur];
    guard++;
  }
  return Uint32Array.from(left);
}

// ============================================================================
// 1. DIJKSTRA
// ============================================================================
export function runDijkstra(graph, scratch, src, dst, recordTrace = true) {
  const t0 = performance.now();
  const stamp = scratch.nextStamp();
  const { distF, prevF, stampF, heapF } = scratch;
  const { fwdOffsets, fwdTo, fwdWeight, nodeMercX, nodeMercY } = graph;

  heapF.clear();
  distF[src] = 0;
  prevF[src] = -1;
  stampF[src] = stamp;
  heapF.push(0, src);

  const trace = recordTrace ? new TraceRecorder(16384) : null;
  let nodesSettled = 0;
  let edgesRelaxed = 0;
  let step = 0;
  let found = false;

  while (heapF.size > 0) {
    const { key: d, val: u } = heapF.pop();
    if (d > distF[u] + 1e-6) continue;
    nodesSettled++;
    step++;
    if (u === dst) {
      found = true;
      break;
    }

    const x1 = recordTrace ? nodeMercX[u] : 0;
    const y1 = recordTrace ? nodeMercY[u] : 0;
    const start = fwdOffsets[u];
    const end = fwdOffsets[u + 1];
    for (let e = start; e < end; e++) {
      edgesRelaxed++;
      const v = fwdTo[e];
      const nd = d + fwdWeight[e];
      if (stampF[v] !== stamp || nd < distF[v]) {
        distF[v] = nd;
        prevF[v] = u;
        stampF[v] = stamp;
        heapF.push(nd, v);
        if (trace) {
          trace.addEdge(x1, y1, nodeMercX[v], nodeMercY[v], step, nd, 0);
        }
      }
    }
  }

  const computeMs = performance.now() - t0;
  const travelTimeSec = found ? distF[dst] : Infinity;
  const pathNodes = found ? reconstructForwardPath(prevF, src, dst) : new Uint32Array(0);
  const finishedTrace = trace ? trace.finish(found ? travelTimeSec : 1) : { buffer: new Float32Array(0), count: 0 };

  return {
    algorithm: 'dijkstra',
    found,
    travelTimeSec,
    distanceMeters: found ? computePathDistanceMeters(graph, pathNodes) : 0,
    computeMs,
    nodesSettled,
    edgesRelaxed,
    shortcutsUnpacked: 0,
    maxStep: step,
    pathNodes,
    pathCoords: buildPathCoords(graph, pathNodes),
    exploredBuffer: finishedTrace.buffer,
    exploredEdgeCount: finishedTrace.count,
    shortcutArcs: new Float32Array(0),
    shortcutArcCount: 0,
    activeLandmarks: new Uint32Array(0),
  };
}

// ============================================================================
// 2. A* (Admissible Haversine Speed Heuristic)
// ============================================================================
export function runAStar(graph, scratch, src, dst, recordTrace = true) {
  const t0 = performance.now();
  const stamp = scratch.nextStamp();
  const { distF, prevF, stampF, heapF } = scratch;
  const { fwdOffsets, fwdTo, fwdWeight, nodeLon, nodeLat, nodeMercX, nodeMercY, maxSpeedMps } = graph;

  const dstLon = nodeLon[dst];
  const dstLat = nodeLat[dst];
  const invSpeed = 1.0 / maxSpeedMps;
  const h = (u) => haversineMeters(nodeLon[u], nodeLat[u], dstLon, dstLat) * invSpeed;

  heapF.clear();
  distF[src] = 0;
  prevF[src] = -1;
  stampF[src] = stamp;
  heapF.push(h(src), src);

  const trace = recordTrace ? new TraceRecorder(8192) : null;
  let nodesSettled = 0;
  let edgesRelaxed = 0;
  let step = 0;
  let found = false;

  while (heapF.size > 0) {
    const { key: f, val: u } = heapF.pop();
    const g = distF[u];
    if (f > g + h(u) + 1e-4) continue;
    nodesSettled++;
    step++;
    if (u === dst) {
      found = true;
      break;
    }

    const x1 = recordTrace ? nodeMercX[u] : 0;
    const y1 = recordTrace ? nodeMercY[u] : 0;
    const start = fwdOffsets[u];
    const end = fwdOffsets[u + 1];
    for (let e = start; e < end; e++) {
      edgesRelaxed++;
      const v = fwdTo[e];
      const nd = g + fwdWeight[e];
      if (stampF[v] !== stamp || nd < distF[v]) {
        distF[v] = nd;
        prevF[v] = u;
        stampF[v] = stamp;
        heapF.push(nd + h(v), v);
        if (trace) {
          trace.addEdge(x1, y1, nodeMercX[v], nodeMercY[v], step, nd, 0);
        }
      }
    }
  }

  const computeMs = performance.now() - t0;
  const travelTimeSec = found ? distF[dst] : Infinity;
  const pathNodes = found ? reconstructForwardPath(prevF, src, dst) : new Uint32Array(0);
  const finishedTrace = trace ? trace.finish(found ? travelTimeSec : 1) : { buffer: new Float32Array(0), count: 0 };

  return {
    algorithm: 'astar',
    found,
    travelTimeSec,
    distanceMeters: found ? computePathDistanceMeters(graph, pathNodes) : 0,
    computeMs,
    nodesSettled,
    edgesRelaxed,
    shortcutsUnpacked: 0,
    maxStep: step,
    pathNodes,
    pathCoords: buildPathCoords(graph, pathNodes),
    exploredBuffer: finishedTrace.buffer,
    exploredEdgeCount: finishedTrace.count,
    shortcutArcs: new Float32Array(0),
    shortcutArcCount: 0,
    activeLandmarks: new Uint32Array(0),
  };
}

// ============================================================================
// 3. BIDIRECTIONAL A* (Consistent Average Potential — 100% Exact)
// ============================================================================
export function runBiAStar(graph, scratch, src, dst, recordTrace = true) {
  const t0 = performance.now();
  if (src === dst) {
    return {
      algorithm: 'bi_astar',
      found: true,
      travelTimeSec: 0,
      distanceMeters: 0,
      computeMs: performance.now() - t0,
      nodesSettled: 1,
      edgesRelaxed: 0,
      shortcutsUnpacked: 0,
      maxStep: 1,
      pathNodes: Uint32Array.from([src]),
      pathCoords: buildPathCoords(graph, [src]),
      exploredBuffer: new Float32Array(0),
      exploredEdgeCount: 0,
      shortcutArcs: new Float32Array(0),
      shortcutArcCount: 0,
      activeLandmarks: new Uint32Array(0),
    };
  }

  const stamp = scratch.nextStamp();
  const { distF, distB, prevF, prevB, stampF, stampB, heapF, heapB } = scratch;
  const {
    fwdOffsets, fwdTo, fwdWeight,
    revOffsets, revFrom, revWeight,
    nodeLon, nodeLat, nodeMercX, nodeMercY, maxSpeedMps,
  } = graph;

  const srcLon = nodeLon[src];
  const srcLat = nodeLat[src];
  const dstLon = nodeLon[dst];
  const dstLat = nodeLat[dst];
  const invSpeed = 1.0 / maxSpeedMps;

  // Consistent average potential: p_f(u) = 0.5 * (h(u, dst) - h(src, u)), p_b(u) = -p_f(u)
  const pf = (u) =>
    0.5 *
    (haversineMeters(nodeLon[u], nodeLat[u], dstLon, dstLat) -
      haversineMeters(srcLon, srcLat, nodeLon[u], nodeLat[u])) *
    invSpeed;

  const pfSrc = pf(src);
  const pfDst = pf(dst);
  const potentialDelta = pfDst - pfSrc;

  heapF.clear();
  heapB.clear();
  distF[src] = 0;
  prevF[src] = -1;
  stampF[src] = stamp;
  heapF.push(0, src); // keyF = distF[u] + pf(u) - pfSrc

  distB[dst] = 0;
  prevB[dst] = -1;
  stampB[dst] = stamp;
  heapB.push(0, dst); // keyB = distB[u] - pf(u) + pfDst

  const trace = recordTrace ? new TraceRecorder(8192) : null;
  let bestDist = INF;
  let meet = -1;
  let nodesSettled = 0;
  let edgesRelaxed = 0;
  let step = 0;

  while (heapF.size > 0 && heapB.size > 0) {
    if (heapF.peekKey() + heapB.peekKey() >= bestDist + potentialDelta - 1e-4) {
      break;
    }

    if (heapF.peekKey() <= heapB.peekKey()) {
      const { key: fk, val: u } = heapF.pop();
      const g = distF[u];
      if (fk > g + pf(u) - pfSrc + 1e-4) continue;
      nodesSettled++;
      step++;

      const x1 = recordTrace ? nodeMercX[u] : 0;
      const y1 = recordTrace ? nodeMercY[u] : 0;
      const start = fwdOffsets[u];
      const end = fwdOffsets[u + 1];
      for (let e = start; e < end; e++) {
        edgesRelaxed++;
        const v = fwdTo[e];
        const nd = g + fwdWeight[e];
        if (stampF[v] !== stamp || nd < distF[v]) {
          distF[v] = nd;
          prevF[v] = u;
          stampF[v] = stamp;
          heapF.push(nd + pf(v) - pfSrc, v);
          if (trace) {
            trace.addEdge(x1, y1, nodeMercX[v], nodeMercY[v], step, nd, 0);
          }
          if (stampB[v] === stamp) {
            const total = nd + distB[v];
            if (total < bestDist) {
              bestDist = total;
              meet = v;
            }
          }
        }
      }
    } else {
      const { key: bk, val: u } = heapB.pop();
      const g = distB[u];
      if (bk > g - pf(u) + pfDst + 1e-4) continue;
      nodesSettled++;
      step++;

      const x1 = recordTrace ? nodeMercX[u] : 0;
      const y1 = recordTrace ? nodeMercY[u] : 0;
      const start = revOffsets[u];
      const end = revOffsets[u + 1];
      for (let e = start; e < end; e++) {
        edgesRelaxed++;
        const v = revFrom[e];
        const nd = g + revWeight[e];
        if (stampB[v] !== stamp || nd < distB[v]) {
          distB[v] = nd;
          prevB[v] = u;
          stampB[v] = stamp;
          heapB.push(nd - pf(v) + pfDst, v);
          if (trace) {
            trace.addEdge(x1, y1, nodeMercX[v], nodeMercY[v], step, nd, 1);
          }
          if (stampF[v] === stamp) {
            const total = distF[v] + nd;
            if (total < bestDist) {
              bestDist = total;
              meet = v;
            }
          }
        }
      }
    }
  }

  const computeMs = performance.now() - t0;
  const found = meet !== -1;
  const pathNodes = found ? reconstructBidirPath(prevF, prevB, src, dst, meet) : new Uint32Array(0);
  const finishedTrace = trace ? trace.finish(found ? bestDist : 1) : { buffer: new Float32Array(0), count: 0 };

  return {
    algorithm: 'bi_astar',
    found,
    travelTimeSec: found ? bestDist : Infinity,
    distanceMeters: found ? computePathDistanceMeters(graph, pathNodes) : 0,
    computeMs,
    nodesSettled,
    edgesRelaxed,
    shortcutsUnpacked: 0,
    maxStep: step,
    pathNodes,
    pathCoords: buildPathCoords(graph, pathNodes),
    exploredBuffer: finishedTrace.buffer,
    exploredEdgeCount: finishedTrace.count,
    shortcutArcs: new Float32Array(0),
    shortcutArcCount: 0,
    activeLandmarks: new Uint32Array(0),
    meetingLonLat: found ? [nodeLon[meet], nodeLat[meet]] : null,
  };
}

// ============================================================================
// 4. ALT (A* + Landmarks + Triangle Inequality on Directed Graph)
// ============================================================================
export function runALT(graph, scratch, src, dst, recordTrace = true) {
  const t0 = performance.now();
  const stamp = scratch.nextStamp();
  const { distF, prevF, stampF, heapF } = scratch;
  const {
    numNodes,
    numLandmarks,
    fwdOffsets, fwdTo, fwdWeight,
    distFromLandmark, distToLandmark,
    nodeMercX, nodeMercY,
  } = graph;

  // Pre-slice destination distances for each landmark (tiny K=12 array -> super cache-friendly)
  const dFromDst = new Float32Array(numLandmarks);
  const dToDst = new Float32Array(numLandmarks);
  const landmarkWins = new Uint32Array(numLandmarks);
  for (let k = 0; k < numLandmarks; k++) {
    dFromDst[k] = distFromLandmark[k * numNodes + dst];
    dToDst[k] = distToLandmark[k * numNodes + dst];
  }

  const hALT = (u, trackWin) => {
    let best = 0;
    let bestK = -1;
    for (let k = 0; k < numLandmarks; k++) {
      const idx = k * numNodes + u;
      const lb1 = dFromDst[k] - distFromLandmark[idx];
      if (lb1 > best) {
        best = lb1;
        bestK = k;
      }
      const lb2 = distToLandmark[idx] - dToDst[k];
      if (lb2 > best) {
        best = lb2;
        bestK = k;
      }
    }
    if (trackWin && bestK >= 0) landmarkWins[bestK]++;
    return best;
  };

  heapF.clear();
  distF[src] = 0;
  prevF[src] = -1;
  stampF[src] = stamp;
  heapF.push(hALT(src, true), src);

  const trace = recordTrace ? new TraceRecorder(4096) : null;
  let nodesSettled = 0;
  let edgesRelaxed = 0;
  let step = 0;
  let found = false;

  while (heapF.size > 0) {
    const { key: f, val: u } = heapF.pop();
    const g = distF[u];
    if (f > g + hALT(u, false) + 1e-3) continue;
    nodesSettled++;
    step++;
    if (u === dst) {
      found = true;
      break;
    }

    const x1 = recordTrace ? nodeMercX[u] : 0;
    const y1 = recordTrace ? nodeMercY[u] : 0;
    const start = fwdOffsets[u];
    const end = fwdOffsets[u + 1];
    for (let e = start; e < end; e++) {
      edgesRelaxed++;
      const v = fwdTo[e];
      const nd = g + fwdWeight[e];
      if (stampF[v] !== stamp || nd < distF[v]) {
        distF[v] = nd;
        prevF[v] = u;
        stampF[v] = stamp;
        heapF.push(nd + hALT(v, recordTrace), v);
        if (trace) {
          trace.addEdge(x1, y1, nodeMercX[v], nodeMercY[v], step, nd, 0);
        }
      }
    }
  }

  const computeMs = performance.now() - t0;
  const travelTimeSec = found ? distF[dst] : Infinity;
  const pathNodes = found ? reconstructForwardPath(prevF, src, dst) : new Uint32Array(0);
  const finishedTrace = trace ? trace.finish(found ? travelTimeSec : 1) : { buffer: new Float32Array(0), count: 0 };

  // Pick top 3 landmarks that actively guided this query
  const ranked = Array.from({ length: numLandmarks }, (_, k) => k)
    .filter((k) => landmarkWins[k] > 0)
    .sort((a, b) => landmarkWins[b] - landmarkWins[a])
    .slice(0, 3);

  return {
    algorithm: 'alt',
    found,
    travelTimeSec,
    distanceMeters: found ? computePathDistanceMeters(graph, pathNodes) : 0,
    computeMs,
    nodesSettled,
    edgesRelaxed,
    shortcutsUnpacked: 0,
    maxStep: step,
    pathNodes,
    pathCoords: buildPathCoords(graph, pathNodes),
    exploredBuffer: finishedTrace.buffer,
    exploredEdgeCount: finishedTrace.count,
    shortcutArcs: new Float32Array(0),
    shortcutArcCount: 0,
    activeLandmarks: Uint32Array.from(ranked),
  };
}

// ============================================================================
// 5. CONTRACTION HIERARCHIES (Upward Bidirectional Search + Exact Unpacking)
// ============================================================================
function findChEdgeMid(offsets, targets, mids, fromNode, toNode) {
  const start = offsets[fromNode];
  const end = offsets[fromNode + 1];
  for (let e = start; e < end; e++) {
    if (targets[e] === toNode) return mids[e];
  }
  return -1;
}

function unpackChEdge(graph, u, v, mid, outPath, counter) {
  if (mid === -1) {
    outPath.push(v);
    return;
  }
  counter.shortcuts++;
  // Because mid was contracted strictly before both u and v:
  //   rank[mid] < rank[u] => edge (u -> mid) lives in chBwd[mid] pointing to u
  //   rank[mid] < rank[v] => edge (mid -> v) lives in chFwd[mid] pointing to v
  const midLeft = findChEdgeMid(graph.chBwdOffsets, graph.chBwdTo, graph.chBwdMid, mid, u);
  const midRight = findChEdgeMid(graph.chFwdOffsets, graph.chFwdTo, graph.chFwdMid, mid, v);
  unpackChEdge(graph, u, mid, midLeft, outPath, counter);
  unpackChEdge(graph, mid, v, midRight, outPath, counter);
}

export function runCH(graph, scratch, src, dst, recordTrace = true) {
  const t0 = performance.now();
  if (src === dst) {
    return {
      algorithm: 'ch',
      found: true,
      travelTimeSec: 0,
      distanceMeters: 0,
      computeMs: performance.now() - t0,
      nodesSettled: 1,
      edgesRelaxed: 0,
      shortcutsUnpacked: 0,
      maxStep: 1,
      pathNodes: Uint32Array.from([src]),
      pathCoords: buildPathCoords(graph, [src]),
      exploredBuffer: new Float32Array(0),
      exploredEdgeCount: 0,
      shortcutArcs: new Float32Array(0),
      shortcutArcCount: 0,
      activeLandmarks: new Uint32Array(0),
    };
  }

  const stamp = scratch.nextStamp();
  const { distF, distB, prevF, prevB, prevEdgeF, prevEdgeB, stampF, stampB, heapF, heapB } = scratch;
  const {
    chFwdOffsets, chFwdTo, chFwdWeight, chFwdMid,
    chBwdOffsets, chBwdTo, chBwdWeight, chBwdMid,
    nodeRank, maxRank, nodeLon, nodeLat, nodeMercX, nodeMercY,
  } = graph;
  const invMaxRank = 1.0 / Math.max(1, maxRank);

  heapF.clear();
  heapB.clear();
  distF[src] = 0;
  prevF[src] = -1;
  prevEdgeF[src] = -1;
  stampF[src] = stamp;
  heapF.push(0, src);

  distB[dst] = 0;
  prevB[dst] = -1;
  prevEdgeB[dst] = -1;
  stampB[dst] = stamp;
  heapB.push(0, dst);

  const trace = recordTrace ? new TraceRecorder(1024) : null;
  const arcs = recordTrace ? new ArcRecorder(512) : null;

  let bestDist = INF;
  let meet = -1;
  let nodesSettled = 0;
  let edgesRelaxed = 0;
  let step = 0;

  while (heapF.size > 0 || heapB.size > 0) {
    const goFwd = heapF.size > 0 && (heapB.size === 0 || heapF.peekKey() <= heapB.peekKey());
    if (goFwd) {
      const { key: d, val: u } = heapF.pop();
      if (d > bestDist) {
        heapF.clear();
        continue;
      }
      if (d > distF[u] + 1e-6) continue;
      nodesSettled++;
      step++;

      if (stampB[u] === stamp && d + distB[u] < bestDist) {
        bestDist = d + distB[u];
        meet = u;
      }

      const x1 = recordTrace ? nodeMercX[u] : 0;
      const y1 = recordTrace ? nodeMercY[u] : 0;
      const start = chFwdOffsets[u];
      const end = chFwdOffsets[u + 1];
      for (let e = start; e < end; e++) {
        edgesRelaxed++;
        const v = chFwdTo[e];
        const nd = d + chFwdWeight[e];
        if (stampF[v] !== stamp || nd < distF[v]) {
          distF[v] = nd;
          prevF[v] = u;
          prevEdgeF[v] = e;
          stampF[v] = stamp;
          heapF.push(nd, v);

          if (trace) {
            const isShortcut = chFwdMid[e] !== -1;
            const x2 = nodeMercX[v];
            const y2 = nodeMercY[v];
            // Keep ground trace strictly to real streets so CH never looks like a flat spiderweb
            if (!isShortcut) {
              trace.addEdge(x1, y1, x2, y2, step, nd, 0);
            } else if (arcs) {
              arcs.addArc(x1, y1, x2, y2, step, 0, nodeRank[v] * invMaxRank, 0);
            }
          }

          if (stampB[v] === stamp) {
            const total = nd + distB[v];
            if (total < bestDist) {
              bestDist = total;
              meet = v;
            }
          }
        }
      }
    } else {
      const { key: d, val: u } = heapB.pop();
      if (d > bestDist) {
        heapB.clear();
        continue;
      }
      if (d > distB[u] + 1e-6) continue;
      nodesSettled++;
      step++;

      if (stampF[u] === stamp && distF[u] + d < bestDist) {
        bestDist = distF[u] + d;
        meet = u;
      }

      const x1 = recordTrace ? nodeMercX[u] : 0;
      const y1 = recordTrace ? nodeMercY[u] : 0;
      const start = chBwdOffsets[u];
      const end = chBwdOffsets[u + 1];
      for (let e = start; e < end; e++) {
        edgesRelaxed++;
        const v = chBwdTo[e];
        const nd = d + chBwdWeight[e];
        if (stampB[v] !== stamp || nd < distB[v]) {
          distB[v] = nd;
          prevB[v] = u;
          prevEdgeB[v] = e;
          stampB[v] = stamp;
          heapB.push(nd, v);

          if (trace) {
            const isShortcut = chBwdMid[e] !== -1;
            const x2 = nodeMercX[v];
            const y2 = nodeMercY[v];
            if (!isShortcut) {
              trace.addEdge(x1, y1, x2, y2, step, nd, 1);
            } else if (arcs) {
              arcs.addArc(x2, y2, x1, y1, step, 0, nodeRank[v] * invMaxRank, 1);
            }
          }

          if (stampF[v] === stamp) {
            const total = distF[v] + nd;
            if (total < bestDist) {
              bestDist = total;
              meet = v;
            }
          }
        }
      }
    }
  }

  // Unpack the winning CH path (converting shortcuts back into real Madrid street intersections)
  let pathNodes = new Uint32Array(0);
  const unpackCounter = { shortcuts: 0 };
  const found = meet !== -1;

  if (found) {
    // Collect upward forward edges from src -> meet
    const fwdChain = [];
    let cur = meet;
    while (cur !== src && cur !== -1) {
      const p = prevF[cur];
      const e = prevEdgeF[cur];
      fwdChain.push({ u: p, v: cur, mid: chFwdMid[e] });
      cur = p;
    }
    fwdChain.reverse();

    // Collect downward edges from meet -> dst (walked backwards along chBwd)
    const bwdChain = [];
    cur = meet;
    while (cur !== dst && cur !== -1) {
      const next = prevB[cur];
      const e = prevEdgeB[cur];
      bwdChain.push({ u: cur, v: next, mid: chBwdMid[e] });
      cur = next;
    }

    const unpacked = [src];
    const winFwdCount = fwdChain.filter((s) => s.mid !== -1).length || 1;
    const winBwdCount = bwdChain.filter((s) => s.mid !== -1).length || 1;
    let fIdx = 0;
    for (const seg of fwdChain) {
      if (arcs && seg.mid !== -1) {
        fIdx++;
        const arcStep = Math.max(1, Math.round(step * (0.25 + 0.72 * (fIdx / winFwdCount))));
        arcs.addArc(
          nodeMercX[seg.u], nodeMercY[seg.u],
          nodeMercX[seg.v], nodeMercY[seg.v],
          arcStep, 1, nodeRank[seg.v] * invMaxRank, 0,
        );
      }
      unpackChEdge(graph, seg.u, seg.v, seg.mid, unpacked, unpackCounter);
    }
    let bIdx = 0;
    for (let i = bwdChain.length - 1; i >= 0; i--) {
      const seg = bwdChain[i];
      if (arcs && seg.mid !== -1) {
        bIdx++;
        const arcStep = Math.max(1, Math.round(step * (0.25 + 0.72 * (bIdx / winBwdCount))));
        arcs.addArc(
          nodeMercX[seg.u], nodeMercY[seg.u],
          nodeMercX[seg.v], nodeMercY[seg.v],
          arcStep, 1, nodeRank[seg.u] * invMaxRank, 1,
        );
      }
    }
    for (const seg of bwdChain) {
      unpackChEdge(graph, seg.u, seg.v, seg.mid, unpacked, unpackCounter);
    }
    pathNodes = Uint32Array.from(unpacked);
  }

  const computeMs = performance.now() - t0;
  const finishedTrace = trace ? trace.finish(found ? bestDist : 1) : { buffer: new Float32Array(0), count: 0 };
  const finishedArcs = arcs ? arcs.finish() : { buffer: new Float32Array(0), count: 0 };

  return {
    algorithm: 'ch',
    found,
    travelTimeSec: found ? bestDist : Infinity,
    distanceMeters: found ? computePathDistanceMeters(graph, pathNodes) : 0,
    computeMs,
    nodesSettled,
    edgesRelaxed,
    shortcutsUnpacked: unpackCounter.shortcuts,
    maxStep: step,
    pathNodes,
    pathCoords: buildPathCoords(graph, pathNodes),
    exploredBuffer: finishedTrace.buffer,
    exploredEdgeCount: finishedTrace.count,
    shortcutArcs: finishedArcs.buffer,
    shortcutArcCount: finishedArcs.count,
    activeLandmarks: new Uint32Array(0),
    meetingLonLat: found ? [nodeLon[meet], nodeLat[meet]] : null,
  };
}

export const ALGORITHMS = {
  dijkstra: runDijkstra,
  astar: runAStar,
  bi_astar: runBiAStar,
  alt: runALT,
  ch: runCH,
};

export function runAlgorithm(name, graph, scratch, src, dst, recordTrace = true) {
  const fn = ALGORITHMS[name];
  if (!fn) throw new Error(`Unknown algorithm: ${name}`);
  return fn(graph, scratch, src, dst, recordTrace);
}
