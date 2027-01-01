> **English** · [Español](ARCHITECTURE.es.md)

# Waylens Architecture — Technical Guide & ADRs

> This document is written for **learning**: it explains not just *what* each part of Waylens does, but *why* every data structure, mathematical invariant, and rendering technique was chosen.

---

## 1. High-Level Overview (Offline vs. Browser Runtime)

Waylens runs **100% client-side with zero paid APIs and zero routing servers**, splitting work into two decoupled phases:

```mermaid
flowchart LR
  OSM["OpenStreetMap (City)"] -->|"pipeline/ (Python + Numba)"| BIN["data/<city>.wlgraph.gz (~5 MB)"]
  BIN -->|"fetch + DecompressionStream"| WORKER["Web Worker (5 TypedArray engines)"]
  WORKER -->|"Transferable Float32Array (zero-copy)"| GPU["MapLibre GL + Custom WebGL2 Layer (60 FPS)"]
  GPU --> UI["Responsive Cartographic UI (EN / ES)"]
```

| Phase | Where it runs | What it does | Typical time |
| :--- | :--- | :--- | :--- |
| **Offline (Pipeline)** | Python 3.12 (`uv` venv or Docker) | Downloads OSM roads, extracts largest SCC, precomputes 12 ALT landmarks and Contraction Hierarchies with Numba | ~1.2 s (cached OSM) |
| **Online (Runtime)** | Browser (Web Worker + WebGL2) | Parses `.wlgraph.gz` zero-copy, runs all 5 exact algorithms, renders wavefronts & 3D CH arches on GPU | ~0.2–10 ms / query |

---

## 2. Repository Structure

```text
waylens/
├── .github/workflows/pages.yml      # Runs tests and deploys static bundle to GitHub Pages
├── pipeline/                        # Host-isolated offline preprocessor (uv venv / Docker)
│   ├── pyproject.toml               # Dependencies: osmnx, networkx, numpy, numba, scipy
│   ├── Dockerfile                   # Optional containerized pipeline runtime
│   ├── src/waylens_pipeline/
│   │   ├── cities.py                # Editable catalog of curated cities & iconic routes
│   │   ├── osm.py                   # OSMnx fetch, largest SCC extraction, travel-time weights
│   │   ├── alt.py                   # 12 perimeter landmarks + 24 Numba Dijkstra trees
│   │   ├── ch.py                    # Contraction Hierarchies (edge pool + witness search) in Numba
│   │   ├── format.py                # Binary .wlgraph (v1) serializer & reader
│   │   └── build_city.py            # CLI `waylens-build`: compiles presets/custom cities & updates cities.json
│   └── tests/
│       └── test_pipeline.py         # pytest suite: ALT, CH, binary round-trip, manifest upsert
├── data/
│   ├── cities.json                  # Auto-maintained city manifest read by the frontend
│   ├── madrid.wlgraph.gz            # Precompiled Madrid binary pack (34,371 nodes, 67,073 edges)
│   └── madrid.meta.json             # Initial view, verified stats, and curated Madrid presets
├── web/                             # Pure ES Modules frontend (zero build step, zero npm)
│   ├── index.html                   # Desktop rail + mobile collapsible bottom sheet
│   ├── styles/main.css              # Swiss cartographic instrument theme (matte charcoal, IBM Plex)
│   └── src/
│       ├── app.js                   # Controller: Guide 1–5, auto-framing, 2D→3D, Duel, X-Ray, mobile sheet
│       ├── ui/
│       │   ├── i18n.js              # Live bilingual EN / ES dictionary & locale formatting
│       │   └── algoInfo.js          # Plain-language story cards, legends, and collapsible math details
│       ├── viz/waylensLayer.js      # Custom WebGL2 layer (wavefronts, 3D CH arches, X-Ray)
│       └── engine/
│           ├── heap.js              # Typed binary Min-Heap (Float64Array + Uint32Array, zero GC)
│           ├── graph.js             # Zero-copy .wlgraph parser + Web Mercator projection + snap
│           ├── algorithms.js        # All 5 exact engines: Dijkstra, A*, Bi-A*, ALT, and CH
│           └── worker.js            # Web Worker isolating compute + zero-copy buffer transfers
├── tests/
│   └── engine.test.mjs              # `node --test`: verifies exact agreement of all 5 engines on Madrid
├── scripts/
│   └── serve.mjs                    # Minimal zero-dependency Node.js static server
├── Dockerfile                       # Lightweight node:22-alpine web container
├── compose.yml                      # Docker Compose (`web` + optional `pipeline` profile)
└── docs/
    ├── ARCHITECTURE.md              # This document (English)
    └── ARCHITECTURE.es.md           # Spanish version
```

---

## 3. Architectural Decision Records (ADRs)

### ADR-01 · Binary `.wlgraph` (CSR) over JSON/GeoJSON
* **Problem:** A graph with 34,371 nodes, 67,073 edges, 12 ALT distance tables, and 162,939 CH edges would exceed 60 MB in JSON and stall the main thread during `JSON.parse`.
* **Decision:** Flat little-endian binary layout (`magic = "WLGR"`, 64-byte header + 4-byte aligned arrays) gzipped to **5.39 MB**.
* **Why CSR (Compressed Sparse Row):** Neighbors of node `u` live contiguously in `fwdTo[fwdOffsets[u] .. fwdOffsets[u+1]]`. In JavaScript, `Uint32Array` and `Float32Array` views map straight onto the `ArrayBuffer` with **zero copies** and strong L1/L2 cache locality.

### ADR-02 · Largest Strongly Connected Component (SCC)
* **Problem:** Real OSM extracts contain one-way traps and disconnected boundary stubs.
* **Decision:** `osm.py` retains the largest strongly connected component.
* **Benefit:** Every `(A, B)` click pair on the map is mutually routable and every ALT landmark distance is finite.

### ADR-03 · `Numba` JIT in Python for Offline Preprocessing
* **Problem:** Contraction Hierarchies runs tens of thousands of local witness searches; pure Python would take minutes per city.
* **Decision:** Implement hot loops (`dijkstra_all`, `_witness_search`, `_build_ch_numba`) with `@njit` over flat `numpy` arrays and a linked edge pool.
* **Measured Madrid build times:**
  * 24 SSSP trees for 12 ALT landmarks: **0.30 s**
  * Full Contraction Hierarchy (95,866 shortcuts): **0.86 s**

### ADR-04 · Mathematical Exactness of All 5 Engines on Directed Graphs
All five algorithms preserve **exact optimality** on directed urban road networks (where `A → B` differs from `B → A` due to one-way streets):

1. **Dijkstra (1959):** Orders nodes strictly by elapsed travel time `g(u)`. Exact baseline.
2. **A\* (1968):** Uses $h(u, t) = \text{haversine}(u, t) / v_{\max}$. In `osm.py`, $v_{\max}$ is derived as $\max_{(u,v)} (\text{haversine}(u,v) / w(u,v)) \times 1.005$, guaranteeing 100% admissibility and consistency.
3. **Bidirectional A\* (Consistent Average Potential):** Naive bidirectional A\* has subtle termination edge cases. We use Goldberg & Harrelson's symmetric potential:
   $$p_f(u) = \frac{1}{2}\big(h(u, t) - h(s, u)\big), \qquad p_b(u) = -p_f(u)$$
   Because reduced edge costs $w'(u,v) = w(u,v) - p_f(u) + p_f(v) \ge 0$, the search is equivalent to bidirectional Dijkstra on non-negative weights and terminates exactly when $\text{top}_F + \text{top}_B \ge \text{best} + p_f(t) - p_f(s)$.
4. **ALT (Landmarks + Triangle Inequality):** Precomputes **both** $d(L_k, v)$ (forward) and $d(v, L_k)$ (reverse) per landmark $L_k$, yielding the tight directed lower bound:
   $$h_{\text{ALT}}(u, t) = \max_{k} \max\Big(0,\; d(L_k, t) - d(L_k, u),\; d(u, L_k) - d(t, L_k)\Big)$$
   The maximum of consistent heuristics remains consistent, cutting Madrid search space by ~5.6×.
5. **Contraction Hierarchies (Geisberger et al., 2008):**
   * **Lazy priority ordering:** $2 \cdot \text{edge\_diff} + \text{contracted\_neighbors} + \text{level}$.
   * **Bounded witness search:** Capping witness search (`max_settled = 75`) is **always 100% exact** (it may add a few redundant shortcuts, never misses a required one).
   * **Table-free recursive unpacking:** When contracting middle node `mid` creates shortcut `(u → v)`, we know `rank[mid] < rank[u]` and `rank[mid] < rank[v]`, so `(u → mid)` always lives in `chBwd[mid]` and `(mid → v)` always lives in `chFwd[mid]`, and neither edge can ever be overwritten once `mid` is contracted.
   * **Sub-millisecond queries (`~200–390 µs`):** Timestamp arrays (`stampF`, `stampB`) in `RoutingScratch` avoid `O(N)` array clears on every query.

### ADR-05 · `Float64Array` Distances Despite `float32` Storage
* **Real bug caught by tests:** Heap keys use `Float64Array`. When `distF` was `Float32Array`, float32 rounding (~`6e-5` around 500 s) caused `d > distF[u] + 1e-6` to skip valid nodes as stale. Upgrading `distF / distB` to `Float64Array` (~270 KB extra RAM) completely resolved it.

### ADR-06 · 60 FPS GPU Timeline Scrubbing (WebGL2)
* The Web Worker packs all explored segments into one flat `Float32Array` (`[x1, y1, step, costNorm, side, ...]`) in normalized Web Mercator coordinates and transfers it zero-copy to the GPU once.
* Scrubbing the timeline updates a single `uniform float uCurrentStep` (`if (aStep > uCurrentStep) discard;`), sustaining 60 FPS with a live wavefront glow shader.
* The winning optimal route uses MapLibre's native rounded `line` layer (`line-join: round`, `line-cap: round`) for clean corners on roundabouts, while WebGL2 renders exploration waves and 3D parabolic CH shortcut arches.

### ADR-07 · Host Isolation & Zero-Build Web Runtime
* **Python:** Isolated in `pipeline/.venv` via `uv` (CPython 3.12) or containerized via `pipeline/Dockerfile`.
* **Web:** Native ES Modules + MapLibre GL JS + OpenFreeMap Dark vector tiles (zero API keys, zero `npm install`), runnable via `node scripts/serve.mjs`, `docker compose up web`, or GitHub Pages.

### ADR-08 · Learning-First Visual Design & Responsive Mobile Sheet
* **Single left story rail (desktop) + collapsible bottom sheet (mobile `<= 768px`):** Keeps 75%+ of the screen open for the map, auto-frames **A** and **B** via `fitBounds` with viewport-aware padding, and keeps math formulas behind an optional `<details>` toggle.
* **Clean CH visualization (no spiderweb):** Ground traces show only real local neighborhood streets around `A` and `B`, while only the winning 3D shortcut arches are displayed by default (with an optional `Extra arcs` toggle), smoothly tilting from 2D (steps 1–4) into 3D on step 5.

### ADR-09 · Multi-City Extensibility (`data/cities.json`) & Bilingual i18n
* `waylens-build` automatically registers any preset or `--custom-id` city into `data/cities.json`, decoupling the frontend completely from hardcoded cities.
* Asset URLs are resolved relative to `window.location.href` (`resolveAssetUrl`) so local root `/` and GitHub Pages subpath `/waylens/` work identically.
* Live `EN / ES` switching (`web/src/ui/i18n.js`) translates all UI labels, legends, pins, numbers, and story cards without reloading.

---

## 4. Real Madrid Benchmark Numbers

Reference route: **Barajas Airport → Casa de Campo** (`28 min 53 s`, `19.2 km`) on `34,371` nodes and `67,073` directed edges:

| Algorithm | Intersections settled | CPU time (JS Worker) | Node reduction vs. Dijkstra |
| :--- | ---: | ---: | ---: |
| **Dijkstra** | 32,922 | ~4.7 ms | 1.0× |
| **A\*** (Haversine) | 28,775 | ~9.7 ms | 1.1× |
| **Bi-A\*** (Consistent) | 14,698 | ~9.4 ms | 2.2× |
| **ALT** (12 landmarks) | 5,894 | ~2.6 ms | 5.6× |
| **Contraction Hierarchies** | **331** | **~200 µs** | **99.5×** |

> All five engines return the exact same optimal travel time (`28 min 53 s`) and valid street-by-street route, continuously verified by `tests/engine.test.mjs`.
