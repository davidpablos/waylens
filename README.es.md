> [English](README.md) · **Español** · **Rama: `rust` (100 % Rust + WebAssembly)** *(ver `main` para la versión Python + Numba + JS)*

# Waylens (rama `rust`)

**Inside modern map routing — impulsado al 100 % por Rust + WebAssembly.** Visualizador interactivo en WebGL2 a 60 FPS que compara cinco algoritmos exactos sobre redes reales de **OpenStreetMap** (empezando por **Madrid**) — desde **Dijkstra (1959)** hasta **Contraction Hierarchies (2008)** corriendo en **~51 µs** dentro de un Web Worker.

* **Única fuente de verdad (`crates/waylens-core`):** Un solo crate en Rust puro implementa el formato binario CSR `.wlgraph`, los constructores de ALT y Contraction Hierarchies y los 5 motores exactos — compartido entre el CLI offline (`waylens-cli`) y el módulo WebAssembly del navegador (`waylens-wasm`, solo **200 KB**).
* **Compatible byte a byte** con los paquetes `.wlgraph.gz` generados en la rama `main`.
* **100 % gratuito, sin API keys y aislado del host:** OpenStreetMap + OpenFreeMap Dark + builds Docker aislados para WASM, CLI y Web.
* **Bilingüe (EN / ES) y responsive para móvil:** Guía 1–5, Duelo, Rayos X y panel inferior plegable en móvil.

---

## Benchmark Real: Rust/WASM (`rust`) vs. JS (`main`)

Medido sobre **Aeropuerto Barajas → Casa de Campo** (`34.371` nodos, `67.073` aristas dirigidas, `28 min 53 s`, `19.2 km`):

| Algoritmo | Cruces asentados | JS Worker (`main`) | Rust / WASM (`rust`) | Mejora WASM |
| :--- | ---: | ---: | ---: | ---: |
| **Dijkstra** | 32.922 | 4.71 ms | **2.58 ms** | 1.8× |
| **A\*** (Haversine) | 28.775 | 9.71 ms | **4.14 ms** | 2.3× |
| **Bi-A\*** (Consistente) | 14.698 | 9.41 ms | **3.72 ms** | 2.5× |
| **ALT** (12 faros) | 5.894 | 2.56 ms | **1.06 ms** | 2.4× |
| **Contraction Hierarchies** | **331** | 200 µs | **51 µs** | **3.9×** |

---

## Arranque rápido (aislado del host)

### Opción 1 · Docker (cero dependencias en tu máquina)

```bash
docker compose up --build web
```

Abre `http://localhost:4173`.

### Opción 2 · Local con Node.js

El bundle WASM compilado (`web/src/wasm/`, 200 KB) y el paquete de Madrid (`data/madrid.wlgraph.gz`, 5.4 MB) ya vienen listos:

```bash
node scripts/serve.mjs
```

Abre `http://127.0.0.1:4173`.

---

## Recompilar WebAssembly (aislado en Docker)

Sin instalar `rustup`, `wasm32-unknown-unknown` ni `wasm-bindgen-cli` en tu máquina:

```bash
docker compose --profile wasm run --rm --build -u "$(id -u):$(id -g)" -e CARGO_HOME=/tmp/cargo wasm
```

Compila `crates/waylens-wasm` en modo `--release` y genera `web/src/wasm/waylens_wasm.js` + `waylens_wasm_bg.wasm`.

---

## Añadir nuevas ciudades (`waylens-cli` en Rust puro)

`waylens-build` descarga las calles directamente de OpenStreetMap (Overpass API), extrae la mayor componente fuertemente conexa (Tarjan SCC iterativo), calcula 12 faros ALT + Contraction Hierarchies en Rust, verifica 40 rutas aleatorias y actualiza `data/cities.json` automáticamente.

### Presets listos (`madrid`, `barcelona`, `paris`, `manhattan`)

```bash
# Cargo nativo
cargo run --release -p waylens-cli -- --city barcelona --out-dir data

# O 100 % aislado en Docker
docker compose --profile cli run --rm cli --city barcelona --out-dir /workspace/data
```

### Cualquier ciudad del mundo en 1 comando

```bash
cargo run --release -p waylens-cli -- \
  --custom-id sevilla \
  --name "Sevilla" \
  --country "Spain" \
  --lat 37.3891 \
  --lon -5.9845 \
  --dist-m 7000 \
  --out-dir data
```

---

## Tests

```bash
# Tests nativos en Rust (grid dirigido sintético + 25 rutas reales de Madrid en los 5 motores)
cargo test --workspace --release

# Tests de integración en Node directamente contra el WebAssembly compilado
node --test tests/*.test.mjs
```

---

## Arquitectura y comparativa de stacks

El mapa completo de crates, los ADRs (ADR-01 a ADR-10) y la comparativa detallada **Python+Numba+JS (`main`) vs. Rust+WASM (`rust`)** están en [**docs/ARCHITECTURE.es.md**](docs/ARCHITECTURE.es.md) (inglés: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
