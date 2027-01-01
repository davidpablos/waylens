> **English** · [Español](README.es.md)

# Waylens

**Inside modern map routing.** An interactive 60 FPS WebGL2 visualizer comparing five exact shortest-path algorithms on real **OpenStreetMap** road networks (starting with **Madrid**) — from **Dijkstra (1959)** to **Contraction Hierarchies (2008)**, the technique behind modern routing engines that answer city-wide queries in microseconds.

🌐 **Live demo:** https://davidpablos.github.io/waylens/ *(desktop & mobile, EN / ES)*

* **100% free, zero API keys:** OpenStreetMap road data + OpenFreeMap Dark vector tiles + all routing runs client-side inside a Web Worker.
* **5 exact routing engines cross-verified against each other:** `Dijkstra`, `A*`, `Bidirectional A*` (consistent potential), `ALT` (12 perimeter landmarks), and `Contraction Hierarchies` (with recursive shortcut unpacking and 3D shortcut arches).
* **Three interactive modes:**
  * **Guide 1–5:** plain-language step-by-step walkthrough on the same route (from Dijkstra to Contraction Hierarchies), with a live ticking intersection counter, visual legends, and collapsible technical formulas.
  * **Duel:** race two engines simultaneously on the same route with a GPU-scrubbed timeline (e.g. **Dijkstra vs. CH**: 32,922 intersections vs. 331).
  * **X-Ray:** filter any city by contraction rank to watch ring roads, avenues, and 3D highway shortcuts emerge purely from graph math.

---

## Quick Start (Host-Isolated)

### Option 1 · Docker (zero host dependencies)

```bash
docker compose up --build web
```

Open `http://localhost:4173`.

### Option 2 · Local Node.js (zero `npm install` or build step)

The precompiled Madrid binary pack (`data/madrid.wlgraph.gz`, 5.4 MB) is included:

```bash
node scripts/serve.mjs
```

Open `http://127.0.0.1:4173`.

### Option 3 · Free GitHub Pages Deployment

The repository includes `.github/workflows/pages.yml`, which runs the exactness test suite and publishes the static site on every push to `main`:

1. In GitHub, open **Settings → Pages**.
2. Under **Build and deployment → Source**, choose **GitHub Actions**.
3. Your live instance will be available at `https://davidpablos.github.io/waylens/`.

---

## Adding New Cities (No JavaScript Changes Needed)

Waylens automatically discovers every compiled city via `data/cities.json`. Running `waylens-build` generates `<city>.wlgraph.gz` + `<city>.meta.json` and updates `data/cities.json` — the city appears immediately in the header selector (and supports deep links like `?city=barcelona&lang=en`).

Road graphs are fetched from **OpenStreetMap** via `osmnx` (Overpass API) once during offline preprocessing and cached locally; the dark vector basemap comes from **OpenFreeMap**, which covers the entire planet with zero API keys.

### Option A · Built-in City Presets

`pipeline/src/waylens_pipeline/cities.py` already includes curated configs for `madrid`, `barcelona`, `paris`, and `manhattan`:

```bash
# With uv (isolated virtualenv in pipeline/.venv)
cd pipeline
uv sync --python 3.12
uv run waylens-build --city barcelona --out-dir ../data

# Or fully isolated with Docker
docker compose --profile pipeline run --rm pipeline --city barcelona --out-dir /workspace/data
```

### Option B · Any City on Earth in One Command

Pass center coordinates (`--lat`, `--lon`) and radius in meters (`--dist-m`); Waylens automatically generates 3 cross-city routes and registers the city in `data/cities.json`:

```bash
cd pipeline
uv run waylens-build \
  --custom-id seville \
  --name "Seville" \
  --country "Spain" \
  --lat 37.3891 \
  --lon -5.9845 \
  --dist-m 7000 \
  --out-dir ../data
```

### Option C · Custom City with Curated Iconic Routes

1. Add a new entry to `CITY_CONFIGS` in `pipeline/src/waylens_pipeline/cities.py` (`center`, `dist_m`, `initial_view`, and `presets` with `[lon, lat]` coordinates).
2. Run `uv run waylens-build --city <your-city> --out-dir ../data`.
3. Reload the app and select your city in the top dropdown.

### Sizing Guide (`--dist-m` & `--landmarks`)

| City size | Recommended `--dist-m` | Approx. nodes | `.wlgraph.gz` size | ALT + CH build time |
| :--- | ---: | ---: | ---: | ---: |
| Medium city (Bilbao, Seville, Zurich) | `6000` – `7500` m | 10k – 20k | 1.5 – 3.5 MB | ~0.5 s |
| Major capital (Madrid, Barcelona, Paris) | `8500` – `10500` m | 25k – 40k | 4.0 – 6.0 MB | ~1.2 s |
| Megacity / metro area | `12000` – `15000` m | 50k – 90k | 8.0 – 14 MB | ~3 – 5 s |

> Tip: keep `--landmarks 12` (default); increasing to 16 barely tightens ALT while growing the binary by ~30%.

---

## Correctness Tests

Verify that all 5 algorithms return the exact same optimal travel time and that every shortcut unpacked by CH maps to real road edges:

```bash
# JS engines on real Madrid graph (all presets + 25 random routes + manifest)
node --test tests/*.test.mjs

# Python pipeline (ALT admissibility + CH exactness + binary round-trip + manifest)
cd pipeline && uv run pytest -v
```

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `1` – `5` | Jump directly to Dijkstra, A\*, Bi-A\*, ALT, or CH |
| `←` / `→` | Previous / next step in **Guide 1–5** |
| `Space` | Play / pause animation |
| `R` | Generate a random route |
| Click / Drag | Set or drag **A · Origin** and **B · Dest** pins |

---

## Architecture & Learning Guide

All architectural decisions (ADR-01 through ADR-09), the binary `.wlgraph` layout, directed-graph proofs for all 5 algorithms, and WebGL2 GPU scrubbing details are documented in [**docs/ARCHITECTURE.md**](docs/ARCHITECTURE.md) (also available in Spanish: [docs/ARCHITECTURE.es.md](docs/ARCHITECTURE.es.md)).
