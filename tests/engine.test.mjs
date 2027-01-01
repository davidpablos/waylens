import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initSync, WaylensEngine } from '../web/src/wasm/waylens_wasm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WASM_PATH = path.join(ROOT, 'web', 'src', 'wasm', 'waylens_wasm_bg.wasm');
const DATA_PATH = path.join(ROOT, 'data', 'madrid.wlgraph.gz');
const META_PATH = path.join(ROOT, 'data', 'madrid.meta.json');
const MANIFEST_PATH = path.join(ROOT, 'data', 'cities.json');

let engine = null;

function getEngine() {
  if (!engine) {
    initSync({ module: fs.readFileSync(WASM_PATH) });
    const bytes = fs.readFileSync(DATA_PATH);
    engine = new WaylensEngine(bytes);
  }
  return engine;
}

test('WASM module, cities.json manifest, and Madrid .wlgraph.gz load cleanly', () => {
  assert.ok(fs.existsSync(WASM_PATH), 'Compiled WASM must exist at web/src/wasm/waylens_wasm_bg.wasm');
  assert.ok(fs.existsSync(MANIFEST_PATH), 'data/cities.json must exist');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
  assert.ok(manifest.cities.some((c) => c.id === 'madrid'));

  const eng = getEngine();
  const info = JSON.parse(eng.graph_info_json());
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf-8'));
  assert.equal(info.numNodes, meta.stats.nodes);
  assert.equal(info.numEdges, meta.stats.edges);
  assert.equal(info.numLandmarks, meta.stats.landmarks);
});

test('All 5 Rust/WASM routing engines return exact identical travel time on all Madrid presets', () => {
  const eng = getEngine();
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf-8'));
  const algos = ['dijkstra', 'astar', 'bi_astar', 'alt', 'ch'];

  for (const preset of meta.presets) {
    const refOut = eng.run_query('dijkstra', preset.fromNode, preset.toNode, false);
    const refTime = refOut.travel_time_sec();
    const refNodes = refOut.nodes_settled();
    assert.ok(refOut.found(), `Dijkstra failed on ${preset.id}`);
    refOut.free();

    for (const name of algos) {
      const out = eng.run_query(name, preset.fromNode, preset.toNode, true);
      assert.ok(out.found(), `${name} failed on ${preset.id}`);
      const err = Math.abs(out.travel_time_sec() - refTime);
      assert.ok(
        err < 0.05,
        `${name} mismatch on ${preset.id}: ${out.travel_time_sec()} vs ${refTime}`,
      );
      const pathNodes = out.path_nodes();
      assert.equal(pathNodes[0], preset.fromNode);
      assert.equal(pathNodes[pathNodes.length - 1], preset.toNode);

      if (name === 'ch' && refNodes > 2000) {
        assert.ok(
          out.nodes_settled() < refNodes * 0.15,
          `Expected CH (${out.nodes_settled()}) << Dijkstra (${refNodes})`,
        );
      }
      out.free();
    }
  }
});

test('Snap and X-Ray work cleanly in Rust/WASM', () => {
  const eng = getEngine();
  const snap = JSON.parse(eng.snap_node_json(-3.7035, 40.4169));
  assert.ok(Math.abs(snap.lon - -3.7035) < 0.005);
  assert.ok(Math.abs(snap.lat - 40.4169) < 0.005);

  const xray = eng.get_xray(0.75);
  assert.ok(xray.road_edge_count() > 1000);
  assert.ok(xray.arc_count() > 1000);
  xray.free();
});
