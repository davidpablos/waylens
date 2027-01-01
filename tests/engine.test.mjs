import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { parseWlGraph, snapToNearestNode } from '../web/src/engine/graph.js';
import { ALGORITHMS, RoutingScratch, runAlgorithm } from '../web/src/engine/algorithms.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.resolve(__dirname, '..', 'data', 'madrid.wlgraph.gz');
const META_PATH = path.resolve(__dirname, '..', 'data', 'madrid.meta.json');
const MANIFEST_PATH = path.resolve(__dirname, '..', 'data', 'cities.json');

function loadMadridGraph() {
  const gz = fs.readFileSync(DATA_PATH);
  const raw = zlib.gunzipSync(gz);
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  return parseWlGraph(ab);
}

test('cities.json manifest and Madrid .wlgraph.gz load cleanly', () => {
  assert.ok(fs.existsSync(MANIFEST_PATH), 'data/cities.json must exist');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
  assert.ok(Array.isArray(manifest.cities) && manifest.cities.length >= 1);
  assert.ok(manifest.cities.some((c) => c.id === 'madrid'));
  assert.ok(fs.existsSync(DATA_PATH), 'data/madrid.wlgraph.gz must exist');
  assert.ok(fs.existsSync(META_PATH), 'data/madrid.meta.json must exist');

  const graph = loadMadridGraph();
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf-8'));

  assert.equal(graph.numNodes, meta.stats.nodes);
  assert.equal(graph.numEdges, meta.stats.edges);
  assert.equal(graph.numLandmarks, meta.stats.landmarks);
  assert.ok(graph.numNodes > 5000, `Expected >5k Madrid nodes, got ${graph.numNodes}`);
  assert.ok(graph.numChFwdEdges > 0 && graph.numChBwdEdges > 0);
});

test('All 5 routing algorithms return exact identical optimal travel time on all Madrid presets', () => {
  const graph = loadMadridGraph();
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf-8'));
  const scratch = new RoutingScratch(graph.numNodes);
  const algoNames = Object.keys(ALGORITHMS);

  for (const preset of meta.presets) {
    const ref = runAlgorithm('dijkstra', graph, scratch, preset.fromNode, preset.toNode, true);
    assert.ok(ref.found, `Preset ${preset.id} must be routable`);
    assert.ok(ref.travelTimeSec > 0 && Number.isFinite(ref.travelTimeSec));

    for (const name of algoNames) {
      const res = runAlgorithm(name, graph, scratch, preset.fromNode, preset.toNode, true);
      assert.ok(res.found, `${name} failed on ${preset.id}`);
      const err = Math.abs(res.travelTimeSec - ref.travelTimeSec);
      assert.ok(
        err < 0.05,
        `${name} mismatch on ${preset.id}: got ${res.travelTimeSec.toFixed(4)}s vs Dijkstra ${ref.travelTimeSec.toFixed(4)}s`,
      );
      assert.equal(res.pathNodes[0], preset.fromNode, `${name} path must start at src`);
      assert.equal(
        res.pathNodes[res.pathNodes.length - 1],
        preset.toNode,
        `${name} path must end at dst`,
      );
      // Verify every step in the unpacked path is a real original road edge and sums to travelTimeSec
      let summedSec = 0;
      for (let i = 0; i + 1 < res.pathNodes.length; i++) {
        const u = res.pathNodes[i];
        const v = res.pathNodes[i + 1];
        let edgeWeight = -1;
        for (let e = graph.fwdOffsets[u]; e < graph.fwdOffsets[u + 1]; e++) {
          if (graph.fwdTo[e] === v) {
            edgeWeight = graph.fwdWeight[e];
            break;
          }
        }
        assert.ok(edgeWeight > 0, `${name} emitted invalid road edge (${u} -> ${v}) on ${preset.id}`);
        summedSec += edgeWeight;
      }
      assert.ok(
        Math.abs(summedSec - res.travelTimeSec) < 0.05,
        `${name} unpacked path sum (${summedSec.toFixed(3)}s) != reported (${res.travelTimeSec.toFixed(3)}s)`,
      );
    }

    // Verify CH actually beats Dijkstra dramatically on cross-city routes
    const ch = runAlgorithm('ch', graph, scratch, preset.fromNode, preset.toNode, false);
    if (ref.nodesSettled > 2000) {
      assert.ok(
        ch.nodesSettled < ref.nodesSettled * 0.15,
        `Expected CH (${ch.nodesSettled}) to settle far fewer nodes than Dijkstra (${ref.nodesSettled}) on ${preset.id}`,
      );
    }
  }
});

test('25 random Madrid routes agree across all 5 algorithms and snap works', () => {
  const graph = loadMadridGraph();
  const scratch = new RoutingScratch(graph.numNodes);

  // Puerta del Sol snap check
  const solNode = snapToNearestNode(graph, -3.7035, 40.4169);
  assert.ok(Math.abs(graph.nodeLon[solNode] - -3.7035) < 0.005);
  assert.ok(Math.abs(graph.nodeLat[solNode] - 40.4169) < 0.005);

  // Deterministic LCG for 25 random pairs
  let seed = 1337;
  const nextInt = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };

  for (let i = 0; i < 25; i++) {
    const src = nextInt(graph.numNodes);
    const dst = nextInt(graph.numNodes);
    const ref = runAlgorithm('dijkstra', graph, scratch, src, dst, false);
    for (const name of ['astar', 'bi_astar', 'alt', 'ch']) {
      const res = runAlgorithm(name, graph, scratch, src, dst, false);
      assert.ok(res.found);
      const err = Math.abs(res.travelTimeSec - ref.travelTimeSec);
      assert.ok(err < 0.05, `${name} mismatch on (${src}->${dst}): ${res.travelTimeSec} vs ${ref.travelTimeSec}`);
    }
  }
});
