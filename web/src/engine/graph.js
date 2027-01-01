/**
 * Zero-copy parser for Waylens binary .wlgraph (v1) format + Web Mercator projection + spatial snap.
 */

export const WLGR_MAGIC = 0x52474c57; // "WLGR" little-endian
export const WLGR_VERSION = 1;
const HEADER_BYTES = 64;

export function lonToMercatorX(lon) {
  return (lon + 180.0) / 360.0;
}

export function latToMercatorY(lat) {
  const sin = Math.sin((lat * Math.PI) / 180.0);
  const y = 0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI;
  return Math.max(0, Math.min(1, y));
}

export function haversineMeters(lon1, lat1, lon2, lat2) {
  const R = 6371000.0;
  const toRad = Math.PI / 180.0;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const p1 = lat1 * toRad;
  const p2 = lat2 * toRad;
  const sdLat = Math.sin(dLat * 0.5);
  const sdLon = Math.sin(dLon * 0.5);
  const a = sdLat * sdLat + Math.cos(p1) * Math.cos(p2) * sdLon * sdLon;
  return 2.0 * R * Math.asin(Math.min(1.0, Math.sqrt(a)));
}

/**
 * Decompress a gzip ArrayBuffer in browser via Web Streams API (returns input unchanged if raw).
 */
export async function maybeDecompressGzip(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      return await new Response(stream).arrayBuffer();
    }
    throw new Error('Gzip decompression requires DecompressionStream (browser) or gunzip (Node).');
  }
  return buffer;
}

export function parseWlGraph(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const magic = view.getUint32(0, true);
  if (magic !== WLGR_MAGIC) {
    throw new Error(`Invalid .wlgraph magic: 0x${magic.toString(16)}`);
  }
  const version = view.getUint32(4, true);
  if (version !== WLGR_VERSION) {
    throw new Error(`Unsupported .wlgraph version: ${version}`);
  }

  const numNodes = view.getUint32(8, true);
  const numEdges = view.getUint32(12, true);
  const numChFwdEdges = view.getUint32(16, true);
  const numChBwdEdges = view.getUint32(20, true);
  const numLandmarks = view.getUint32(24, true);
  const bbox = [
    view.getFloat32(28, true),
    view.getFloat32(32, true),
    view.getFloat32(36, true),
    view.getFloat32(40, true),
  ];
  const maxRank = view.getUint32(44, true);
  const maxSpeedMps = view.getFloat32(48, true);

  let off = HEADER_BYTES;
  const takeF32 = (count) => {
    const arr = new Float32Array(arrayBuffer, off, count);
    off += count * 4;
    return arr;
  };
  const takeU32 = (count) => {
    const arr = new Uint32Array(arrayBuffer, off, count);
    off += count * 4;
    return arr;
  };
  const takeI32 = (count) => {
    const arr = new Int32Array(arrayBuffer, off, count);
    off += count * 4;
    return arr;
  };
  const takeU8Padded = (count) => {
    const arr = new Uint8Array(arrayBuffer, off, count);
    off += (count + 3) & ~3;
    return arr;
  };

  const nodeLon = takeF32(numNodes);
  const nodeLat = takeF32(numNodes);
  const fwdOffsets = takeU32(numNodes + 1);
  const fwdTo = takeU32(numEdges);
  const fwdWeight = takeF32(numEdges);
  const fwdLength = takeF32(numEdges);
  const fwdRoadClass = takeU8Padded(numEdges);
  const revOffsets = takeU32(numNodes + 1);
  const revFrom = takeU32(numEdges);
  const revWeight = takeF32(numEdges);
  const landmarkNodes = takeU32(numLandmarks);
  const distFromLandmark = takeF32(numLandmarks * numNodes);
  const distToLandmark = takeF32(numLandmarks * numNodes);
  const nodeRank = takeU32(numNodes);
  const chFwdOffsets = takeU32(numNodes + 1);
  const chFwdTo = takeU32(numChFwdEdges);
  const chFwdWeight = takeF32(numChFwdEdges);
  const chFwdMid = takeI32(numChFwdEdges);
  const chBwdOffsets = takeU32(numNodes + 1);
  const chBwdTo = takeU32(numChBwdEdges);
  const chBwdWeight = takeF32(numChBwdEdges);
  const chBwdMid = takeI32(numChBwdEdges);

  if (off !== arrayBuffer.byteLength) {
    throw new Error(`Unexpected .wlgraph size: parsed ${off}, total ${arrayBuffer.byteLength}`);
  }

  // Precompute normalized Web Mercator coordinates for instant WebGL buffer emission
  const nodeMercX = new Float32Array(numNodes);
  const nodeMercY = new Float32Array(numNodes);
  for (let i = 0; i < numNodes; i++) {
    nodeMercX[i] = lonToMercatorX(nodeLon[i]);
    nodeMercY[i] = latToMercatorY(nodeLat[i]);
  }

  return {
    numNodes,
    numEdges,
    numChFwdEdges,
    numChBwdEdges,
    numLandmarks,
    bbox,
    maxRank,
    maxSpeedMps,
    nodeLon,
    nodeLat,
    nodeMercX,
    nodeMercY,
    fwdOffsets,
    fwdTo,
    fwdWeight,
    fwdLength,
    fwdRoadClass,
    revOffsets,
    revFrom,
    revWeight,
    landmarkNodes,
    distFromLandmark,
    distToLandmark,
    nodeRank,
    chFwdOffsets,
    chFwdTo,
    chFwdWeight,
    chFwdMid,
    chBwdOffsets,
    chBwdTo,
    chBwdWeight,
    chBwdMid,
  };
}

export function snapToNearestNode(graph, lon, lat) {
  const { numNodes, nodeLon, nodeLat } = graph;
  const cosLat = Math.cos((lat * Math.PI) / 180.0);
  let bestIdx = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < numNodes; i++) {
    const dx = (nodeLon[i] - lon) * cosLat;
    const dy = nodeLat[i] - lat;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Extract precomputed Contraction Hierarchy backbone (top-ranked edges + shortcuts)
 * for the interactive X-Ray 3D visualization.
 */
export function extractChXrayGeometry(graph, minRankRatio = 0.72) {
  const {
    numNodes,
    maxRank,
    nodeRank,
    nodeMercX,
    nodeMercY,
    chFwdOffsets,
    chFwdTo,
    chFwdMid,
  } = graph;
  const minRank = Math.floor(maxRank * minRankRatio);
  const invMax = 1.0 / Math.max(1, maxRank);

  // First pass: count edges
  let roadCount = 0;
  let shortcutCount = 0;
  for (let u = 0; u < numNodes; u++) {
    if (nodeRank[u] < minRank) continue;
    const start = chFwdOffsets[u];
    const end = chFwdOffsets[u + 1];
    for (let e = start; e < end; e++) {
      if (chFwdMid[e] === -1) roadCount++;
      else shortcutCount++;
    }
  }

  // Cap shortcut arcs so the 3D X-Ray remains crisp and readable (~10k highest-level arcs)
  const roads = new Float32Array(roadCount * 2 * 5);
  const arcs = new Float32Array(shortcutCount * 8);
  let rPos = 0;
  let aPos = 0;

  for (let u = 0; u < numNodes; u++) {
    const ru = nodeRank[u];
    if (ru < minRank) continue;
    const x1 = nodeMercX[u];
    const y1 = nodeMercY[u];
    const rNormU = ru * invMax;
    const start = chFwdOffsets[u];
    const end = chFwdOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = chFwdTo[e];
      const x2 = nodeMercX[v];
      const y2 = nodeMercY[v];
      const rNorm = Math.min(rNormU, nodeRank[v] * invMax);
      if (chFwdMid[e] === -1) {
        roads[rPos++] = x1;
        roads[rPos++] = y1;
        roads[rPos++] = rNorm;
        roads[rPos++] = rNorm;
        roads[rPos++] = 0;
        roads[rPos++] = x2;
        roads[rPos++] = y2;
        roads[rPos++] = rNorm;
        roads[rPos++] = rNorm;
        roads[rPos++] = 0;
      } else {
        arcs[aPos++] = x1;
        arcs[aPos++] = y1;
        arcs[aPos++] = x2;
        arcs[aPos++] = y2;
        arcs[aPos++] = 0;
        arcs[aPos++] = 0;
        arcs[aPos++] = rNorm;
        arcs[aPos++] = 2;
      }
    }
  }

  return {
    roadBuffer: roads,
    roadEdgeCount: roadCount,
    arcBuffer: arcs,
    arcCount: shortcutCount,
  };
}
