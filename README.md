> **English** · [Español](README.es.md) · **Branch: `rust` (100% Rust + WebAssembly)** *(see `main` for the Python + Numba + JS version)*

# Waylens (`rust` branch)

**Inside modern map routing — powered 100% by Rust + WebAssembly.** An interactive 60 FPS WebGL2 visualizer comparing five exact shortest-path algorithms on real **OpenStreetMap** road networks (starting with **Madrid**) — from **Dijkstra (1959)** to **Contraction Hierarchies (2008)** running in **~51 µs** inside a browser Web Worker.

* **Single source of truth (`crates/waylens-core`):** One pure-Rust crate implements the `.wlgraph` binary CSR format, ALT & Contraction Hierarchies builders, and all 5 exact routing engines — shared by both the offline CLI (`waylens-cli`) and the browser WebAssembly module (`waylens-wasm`, only **200 KB**).
* **Byte-for-byte compatible** with the `.wlgraph.gz` binary city packs from `main`.
* **100% free, zero API keys, host-isolated:** OpenStreetMap + OpenFreeMap Dark vector tiles + isolated Docker WASM/CLI/Web builds.
* **Bilingual (EN / ES) & mobile-responsive:** Guided 1–5 story mode, Head-to-Head Duel, CH X-Ray, and collapsible mobile bottom sheet.

---

## Real Benchmark: Rust/WASM (`rust`) vs. JS (`main`)

Measured on **Barajas Airport → Casa de Campo** (`34,371` nodes, `67,073` directed edges, `28 min 53 s`, `19.2 km`):

| Algorithm | Intersections settled | JS Worker (`main`) | Rust / WASM (`rust`) | WASM Speedup |
| :--- | ---: | ---: | ---: | ---: |
| **Dijkstra** | 32,922 | 4.71 ms | **2.58 ms** | 1.8× |
| **A\*** (Haversine) | 28,775 | 9.71 ms | **4.14 ms** | 2.3× |
| **Bi-A\*** (Consistent) | 14,698 | 9.41 ms | **3.72 ms** | 2.5× |
| **ALT** (12 landmarks) | 5,894 | 2.56 ms | **1.06 ms** | 2.4× |
| **Contraction Hierarchies** | **331** | 200 µs | **51 µs** | **3.9×** |

---

## Quick Start (Host-Isolated)

### Option 1 · Docker (zero host dependencies)

```bash
docker compose up --build web
```

Open `http://localhost:4173`.

### Option 2 · Local Node.js

The compiled WASM bundle (`web/src/wasm/`, 200 KB) and Madrid pack (`data/madrid.wlgraph.gz`, 5.4 MB) are ready to run:

```bash
node scripts/serve.mjs
```

Open `http://127.0.0.1:4173`.

---

## Rebuilding WebAssembly (Isolated in Docker)

No need to install `rustup`, `wasm32-unknown-unknown`, or `wasm-bindgen-cli` on your host:

```bash
docker compose --profile wasm run --rm --build -u "$(id -u):$(id -g)" -e CARGO_HOME=/tmp/cargo wasm
```

This compiles `crates/waylens-wasm` in release mode and outputs `web/src/wasm/waylens_wasm.js` + `waylens_wasm_bg.wasm`.

---

## Adding New Cities (`waylens-cli` in Pure Rust)

`waylens-build` fetches roads directly from OpenStreetMap (Overpass API), extracts the largest strongly connected component via iterative Tarjan SCC, computes 12 ALT landmarks + Contraction Hierarchies in Rust, verifies 40 random routes, and auto-updates `data/cities.json`.

### Built-in city presets (`madrid`, `barcelona`, `paris`, `manhattan`)

```bash
# Native Cargo
cargo run --release -p waylens-cli -- --city barcelona --out-dir data

# Or 100% isolated in Docker
docker compose --profile cli run --rm cli --city barcelona --out-dir /workspace/data
```

### Any city on Earth in one command

```bash
cargo run --release -p waylens-cli -- \
  --custom-id seville \
  --name "Seville" \
  --country "Spain" \
  --lat 37.3891 \
  --lon -5.9845 \
  --dist-m 7000 \
  --out-dir data
```

---

## Tests

```bash
# Native Rust workspace tests (synthetic directed grid + 25 real Madrid routes across all 5 engines)
cargo test --workspace --release

# Node.js integration tests directly against compiled WebAssembly (waylens_wasm_bg.wasm)
node --test tests/*.test.mjs
```

---

## Architecture & Stack Comparison

Full crate map, ADRs (ADR-01 through ADR-10), and a detailed **Python+Numba+JS (`main`) vs. Rust+WASM (`rust`)** comparison live in [**docs/ARCHITECTURE.md**](docs/ARCHITECTURE.md) (Spanish: [docs/ARCHITECTURE.es.md](docs/ARCHITECTURE.es.md)).
