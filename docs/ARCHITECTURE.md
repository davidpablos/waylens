> **English** · [Español](ARCHITECTURE.es.md) · **Branch: `rust`**

# Waylens Architecture (Rust + WebAssembly Edition)

> Written for **learning**: documents the pure-Rust Cargo workspace architecture, binary format compatibility, isolated Docker WASM builds, and real measured trade-offs against the `main` branch (Python + Numba + JS).

---

## 1. Unified Rust Workspace Architecture

On the `rust` branch, **one single crate (`waylens-core`)** implements the graph format, preprocessing algorithms, and all 5 routing engines — compiled natively for `waylens-cli` and `cargo test`, and to `wasm32-unknown-unknown` for the browser Web Worker:

```mermaid
flowchart LR
  OSM["OpenStreetMap (Overpass API)"] -->|"crates/waylens-cli (Rust)"| BIN["data/<city>.wlgraph.gz (5.4 MB)"]
  CORE["crates/waylens-core (shared CSR + ALT + CH + 5 engines)"] --> CLI["waylens-cli (native)"]
  CORE --> WASM["crates/waylens-wasm (200 KB .wasm)"]
  BIN -->|"fetch -> WaylensEngine::new(bytes)"| WASM
  WASM -->|"Float32Array / Uint32Array (zero-copy transfer)"| GPU["MapLibre GL + Custom WebGL2 Layer (60 FPS)"]
```

---

## 2. Repository Structure (`rust` branch)

```text
waylens/
├── Cargo.toml                       # Workspace root (opt-level=3, thin LTO)
├── crates/
│   ├── waylens-core/                # Zero-C-dep shared core (native + wasm32)
│   │   ├── src/
│   │   │   ├── geo.rs               # Haversine meters + normalized Web Mercator [0, 1]
│   │   │   ├── format.rs            # Binary .wlgraph (v1) + pure-Rust flate2 gzip + snap + X-Ray
│   │   │   ├── alt.rs               # Farthest-point 12 perimeter landmarks + SSSP builder
│   │   │   ├── ch.rs                # Linked edge-pool Contraction Hierarchies + witness search
│   │   │   └── routing.rs           # Timestamped RoutingScratch + all 5 exact engines + CH unpacking
│   │   └── tests/exactness.rs       # Synthetic directed grid + 25 real Madrid routes verification
│   ├── waylens-cli/                 # Pure-Rust offline city compiler (`waylens-build`)
│   │   └── src/
│   │       ├── cities.py -> cities.rs  # Curated city catalog (Madrid, Barcelona, Paris, Manhattan)
│   │       ├── osm.rs               # Overpass JSON fetcher + iterative Tarjan SCC
│   │       └── main.rs              # CLI, 40-route verifier, .wlgraph.gz/.meta.json/cities.json writer
│   └── waylens-wasm/                # Thin wasm-bindgen bridge -> web/src/wasm/ (200 KB)
│       └── src/lib.rs               # Exports WaylensEngine, WasmRouteOutput, WasmXrayOutput
├── docker/
│   ├── wasm-builder.Dockerfile      # Isolated rust:1-slim + wasm32 + wasm-bindgen-cli
│   └── cli.Dockerfile               # Isolated Rust `waylens-build` container
├── web/
│   ├── index.html                   # Single-rail guided story + mobile bottom sheet + WASM badge
│   ├── styles/main.css              # Swiss cartographic instrument theme
│   └── src/
│       ├── wasm/                    # Compiled waylens_wasm.js (18 KB) + waylens_wasm_bg.wasm (200 KB)
│       ├── engine/worker.js         # Thin Web Worker forwarding calls to WaylensEngine
│       ├── viz/waylensLayer.js      # Custom WebGL2 layer (wavefronts, 3D CH arches, X-Ray)
│       ├── ui/{i18n.js,algoInfo.js} # Live EN/ES translations & educational cards
│       └── app.js                   # MapLibre controller, Guide 1–5, Duel, X-Ray, mobile sheet
├── tests/engine.test.mjs            # Node.js tests directly against compiled `waylens_wasm_bg.wasm`
├── data/                            # Byte-compatible Madrid pack + cities.json manifest
├── Dockerfile & compose.yml         # Isolated `web`, `wasm`, and `cli` Docker services
└── docs/
    ├── ARCHITECTURE.md              # This file (English)
    └── ARCHITECTURE.es.md           # Spanish version
```

---

## 3. Side-by-Side Comparison: `main` (Python + JS) vs. `rust` (Rust + WASM)

| Dimension | `main` (Python + Numba + JS) | `rust` (Rust + WebAssembly) |
| :--- | :--- | :--- |
| **Algorithm implementation** | Duplicated: Python/Numba (build) + JS (browser) | **Single codebase (`waylens-core`)** |
| **Binary `.wlgraph` codec** | Written in Python + read in JS | **Single Rust serializer/parser** |
| **Gzip decompression in browser** | Browser `DecompressionStream` | **Pure-Rust `flate2` inside WASM** |
| **Engine bundle size** | ~28 KB raw JS | **200 KB `.wasm` + 18 KB glue JS** |
| **Dijkstra (Barajas → Casa Campo)** | 4.71 ms | **2.58 ms (1.8× faster)** |
| **A\* (Barajas → Casa Campo)** | 9.71 ms | **4.14 ms (2.3× faster)** |
| **Bi-A\* (Barajas → Casa Campo)** | 9.41 ms | **3.72 ms (2.5× faster)** |
| **ALT (Barajas → Casa Campo)** | 2.56 ms | **1.06 ms (2.4× faster)** |
| **CH (Barajas → Casa Campo)** | 200 µs | **51 µs (3.9× faster — ~19,600 routes/s)** |
| **Full test suite (5 engines × Madrid)** | 450 ms (Node) + 0.6 s (pytest) | **140 ms (native Rust) + 153 ms (Node WASM)** |
| **Host isolation** | `uv` venv + Docker | Native `cargo` or 100% Docker (`wasm` & `cli` profiles) |

---

## 4. Key Architectural Decisions (ADRs)

* **ADR-01 to ADR-09:** Identical binary CSR `.wlgraph` layout, largest SCC invariant (iterative Tarjan SCC in `osm.rs` to avoid stack overflow on 50k-node graphs), exact directed-graph math for Dijkstra/A\*/Bi-A\*/ALT/CH, `Float64` heap distances, 60 FPS GPU scrubbing, clean 3D CH winning arches, responsive mobile sheet, multi-city `cities.json`, and live EN/ES i18n.
* **ADR-10 · Isolated Docker WASM Toolchain & Explicit `free()` Memory Hygiene:**
  * Compiling `wasm32-unknown-unknown` + `wasm-bindgen` happens inside `docker/wasm-builder.Dockerfile`, keeping the host OS clean even without `rustup` or `wasm-pack`.
  * In `web/src/engine/worker.js`, every `WasmRouteOutput` and `WasmXrayOutput` copies its typed arrays (`Float32Array` / `Uint32Array`) into transferable JS buffers and immediately calls `.free()` to release linear WASM memory with zero leaks across thousands of queries.
