//! WebAssembly bridge exposing `waylens-core` to the Waylens Web Worker.
//! Zero-copy typed-array outputs (`Float32Array` / `Uint32Array`) feed directly into WebGL2.

use js_sys::{Float32Array, Uint32Array};
use serde::Serialize;
use wasm_bindgen::prelude::*;

use waylens_core::format::WaylensGraph;
use waylens_core::routing::{run_algorithm, Algorithm, RouteResult, RoutingScratch};

#[derive(Serialize)]
struct LandmarkJson {
    index: usize,
    node: u32,
    lon: f32,
    lat: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GraphInfoJson {
    num_nodes: usize,
    num_edges: usize,
    num_ch_fwd_edges: usize,
    num_ch_bwd_edges: usize,
    num_landmarks: usize,
    max_rank: u32,
    max_speed_kph: u32,
    bbox: [f32; 4],
    landmarks: Vec<LandmarkJson>,
}

#[derive(Serialize)]
struct SnapJson {
    node: usize,
    lon: f32,
    lat: f32,
    rank: u32,
}

#[wasm_bindgen]
pub struct WasmRouteOutput {
    inner: RouteResult,
}

#[wasm_bindgen]
impl WasmRouteOutput {
    pub fn algorithm(&self) -> String {
        self.inner.algorithm.as_str().to_string()
    }
    pub fn found(&self) -> bool {
        self.inner.found
    }
    pub fn travel_time_sec(&self) -> f64 {
        self.inner.travel_time_sec
    }
    pub fn distance_meters(&self) -> f64 {
        self.inner.distance_meters
    }
    pub fn nodes_settled(&self) -> u32 {
        self.inner.nodes_settled
    }
    pub fn edges_relaxed(&self) -> u32 {
        self.inner.edges_relaxed
    }
    pub fn shortcuts_unpacked(&self) -> u32 {
        self.inner.shortcuts_unpacked
    }
    pub fn max_step(&self) -> u32 {
        self.inner.max_step
    }
    pub fn explored_edge_count(&self) -> usize {
        self.inner.explored_edge_count
    }
    pub fn shortcut_arc_count(&self) -> usize {
        self.inner.shortcut_arc_count
    }
    pub fn path_nodes(&self) -> Uint32Array {
        Uint32Array::from(self.inner.path_nodes.as_slice())
    }
    pub fn path_coords(&self) -> Float32Array {
        Float32Array::from(self.inner.path_coords.as_slice())
    }
    pub fn path_lon_lat(&self) -> Float32Array {
        Float32Array::from(self.inner.path_lon_lat.as_slice())
    }
    pub fn explored_buffer(&self) -> Float32Array {
        Float32Array::from(self.inner.explored_buffer.as_slice())
    }
    pub fn shortcut_arcs(&self) -> Float32Array {
        Float32Array::from(self.inner.shortcut_arcs.as_slice())
    }
    pub fn active_landmarks(&self) -> Uint32Array {
        Uint32Array::from(self.inner.active_landmarks.as_slice())
    }
    pub fn meeting_lon_lat(&self) -> Float32Array {
        match self.inner.meeting_lon_lat {
            Some([lon, lat]) => Float32Array::from([lon, lat].as_slice()),
            None => Float32Array::new_with_length(0),
        }
    }
}

#[wasm_bindgen]
pub struct WasmXrayOutput {
    road_buffer: Vec<f32>,
    road_edge_count: usize,
    arc_buffer: Vec<f32>,
    arc_count: usize,
}

#[wasm_bindgen]
impl WasmXrayOutput {
    pub fn road_buffer(&self) -> Float32Array {
        Float32Array::from(self.road_buffer.as_slice())
    }
    pub fn road_edge_count(&self) -> usize {
        self.road_edge_count
    }
    pub fn arc_buffer(&self) -> Float32Array {
        Float32Array::from(self.arc_buffer.as_slice())
    }
    pub fn arc_count(&self) -> usize {
        self.arc_count
    }
}

#[wasm_bindgen]
pub struct WaylensEngine {
    graph: WaylensGraph,
    scratch: RoutingScratch,
}

#[wasm_bindgen]
impl WaylensEngine {
    /// Load a raw `.wlgraph` or gzipped `.wlgraph.gz` binary pack directly in Rust/WASM.
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8]) -> Result<WaylensEngine, JsValue> {
        let graph = WaylensGraph::from_bytes(bytes).map_err(|e| JsValue::from_str(&e))?;
        let scratch = RoutingScratch::new(graph.num_nodes);
        Ok(Self { graph, scratch })
    }

    pub fn graph_info_json(&self) -> String {
        let landmarks = self
            .graph
            .landmark_nodes
            .iter()
            .enumerate()
            .map(|(idx, &node)| LandmarkJson {
                index: idx,
                node,
                lon: self.graph.node_lon[node as usize],
                lat: self.graph.node_lat[node as usize],
            })
            .collect();

        let info = GraphInfoJson {
            num_nodes: self.graph.num_nodes,
            num_edges: self.graph.num_edges,
            num_ch_fwd_edges: self.graph.num_ch_fwd_edges,
            num_ch_bwd_edges: self.graph.num_ch_bwd_edges,
            num_landmarks: self.graph.num_landmarks,
            max_rank: self.graph.max_rank,
            max_speed_kph: (self.graph.max_speed_mps * 3.6).round() as u32,
            bbox: self.graph.bbox,
            landmarks,
        };
        serde_json::to_string(&info).unwrap_or_else(|_| "{}".into())
    }

    pub fn snap_node_json(&self, lon: f32, lat: f32) -> String {
        let node = self.graph.snap_to_nearest_node(lon, lat);
        let snap = SnapJson {
            node,
            lon: self.graph.node_lon[node],
            lat: self.graph.node_lat[node],
            rank: self.graph.node_rank[node],
        };
        serde_json::to_string(&snap).unwrap_or_else(|_| "{}".into())
    }

    pub fn run_query(
        &mut self,
        algorithm: &str,
        src: u32,
        dst: u32,
        record_trace: bool,
    ) -> Result<WasmRouteOutput, JsValue> {
        let algo = Algorithm::from_str(algorithm).map_err(|e| JsValue::from_str(&e))?;
        let res = run_algorithm(
            algo,
            &self.graph,
            &mut self.scratch,
            src as usize,
            dst as usize,
            record_trace,
        );
        Ok(WasmRouteOutput { inner: res })
    }

    pub fn get_xray(&self, min_rank_ratio: f32) -> WasmXrayOutput {
        let xray = self.graph.extract_ch_xray(min_rank_ratio);
        WasmXrayOutput {
            road_buffer: xray.road_buffer,
            road_edge_count: xray.road_edge_count,
            arc_buffer: xray.arc_buffer,
            arc_count: xray.arc_count,
        }
    }
}
