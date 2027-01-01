> [English](ARCHITECTURE.md) · **Español** · **Rama: `rust`**

# Arquitectura de Waylens (Edición Rust + WebAssembly)

> Escrito para **aprender**: documenta el workspace puro en Rust, la compatibilidad binaria con `main`, la compilación WASM aislada en Docker y las métricas reales frente a la rama `main` (Python + Numba + JS).

---

## 1. Workspace Unificado en Rust

En la rama `rust`, **un único crate (`waylens-core`)** implementa el formato de grafo, los preprocesadores y los 5 algoritmos exactos — compilándose en nativo para `waylens-cli` y `cargo test`, y a `wasm32-unknown-unknown` para el Web Worker del navegador:

```mermaid
flowchart LR
  OSM["OpenStreetMap (Overpass API)"] -->|"crates/waylens-cli (Rust)"| BIN["data/<ciudad>.wlgraph.gz (5.4 MB)"]
  CORE["crates/waylens-core (CSR + ALT + CH + 5 motores)"] --> CLI["waylens-cli (nativo)"]
  CORE --> WASM["crates/waylens-wasm (200 KB .wasm)"]
  BIN -->|"fetch -> WaylensEngine::new(bytes)"| WASM
  WASM -->|"Float32Array / Uint32Array (transferencia zero-copy)"| GPU["MapLibre GL + Custom WebGL2 Layer (60 FPS)"]
```

---

## 2. Estructura del Repositorio (rama `rust`)

```text
waylens/
├── Cargo.toml                       # Workspace raíz (opt-level=3, thin LTO)
├── crates/
│   ├── waylens-core/                # Core compartido sin dependencias C (nativo + wasm32)
│   │   ├── src/
│   │   │   ├── geo.rs               # Haversine en metros + proyección Web Mercator [0, 1]
│   │   │   ├── format.rs            # Binario .wlgraph (v1) + flate2 gzip puro + snap + X-Ray
│   │   │   ├── alt.rs               # Selección de 12 faros perimetrales + tablas SSSP
│   │   │   ├── ch.rs                # Contraction Hierarchies con edge pool enlazado + witness search
│   │   │   └── routing.rs           # RoutingScratch con timestamps + 5 motores exactos + desempaquetado CH
│   │   └── tests/exactness.rs       # Grid dirigido sintético + 25 rutas reales de Madrid
│   ├── waylens-cli/                 # Compilador offline en Rust puro (`waylens-build`)
│   │   └── src/
│   │       ├── cities.rs            # Catálogo editable (Madrid, Barcelona, París, Manhattan)
│   │       ├── osm.rs               # Consulta Overpass JSON + Tarjan SCC iterativo
│   │       └── main.rs              # CLI, verificador de 40 rutas y generador de data/
│   └── waylens-wasm/                # Puente ligero wasm-bindgen -> web/src/wasm/ (200 KB)
│       └── src/lib.rs               # Expone WaylensEngine, WasmRouteOutput y WasmXrayOutput
├── docker/
│   ├── wasm-builder.Dockerfile      # Imagen aislada rust:1-slim + wasm32 + wasm-bindgen-cli
│   └── cli.Dockerfile               # Contenedor aislado para `waylens-build`
├── web/
│   ├── index.html                   # Guía 1–5 + panel móvil plegable + insignia WASM
│   ├── styles/main.css              # Estilo instrumento cartográfico suizo
│   └── src/
│       ├── wasm/                    # Compilados waylens_wasm.js (18 KB) + waylens_wasm_bg.wasm (200 KB)
│       ├── engine/worker.js         # Web Worker ligero que delega todo a WaylensEngine
│       ├── viz/waylensLayer.js      # Custom Layer WebGL2 (ondas, arcos 3D CH, Rayos X)
│       ├── ui/{i18n.js,algoInfo.js} # Traducciones EN/ES en vivo y fichas didácticas
│       └── app.js                   # Controlador MapLibre, Guía 1–5, Duelo, Rayos X y móvil
├── tests/engine.test.mjs            # Tests en Node directamente contra `waylens_wasm_bg.wasm`
├── data/                            # Paquete de Madrid compatible byte a byte + cities.json
├── Dockerfile y compose.yml         # Servicios Docker aislados: `web`, `wasm` y `cli`
└── docs/
    ├── ARCHITECTURE.md              # Versión en inglés
    └── ARCHITECTURE.es.md           # Este documento (Español)
```

---

## 3. Comparativa Directa: `main` (Python + JS) vs. `rust` (Rust + WASM)

| Dimensión | `main` (Python + Numba + JS) | `rust` (Rust + WebAssembly) |
| :--- | :--- | :--- |
| **Implementación de algoritmos** | Duplicada: Python/Numba (build) + JS (web) | **Un único código fuente (`waylens-core`)** |
| **Formato binario `.wlgraph`** | Escritura en Python + lectura en JS | **Un único serializador/lector en Rust** |
| **Descompresión gzip en web** | `DecompressionStream` del navegador | **`flate2` puro en Rust dentro de WASM** |
| **Tamaño del motor en web** | ~28 KB JS | **200 KB `.wasm` + 18 KB glue JS** |
| **Dijkstra (Barajas → Casa Campo)** | 4.71 ms | **2.58 ms (1.8× más rápido)** |
| **A\* (Barajas → Casa Campo)** | 9.71 ms | **4.14 ms (2.3× más rápido)** |
| **Bi-A\* (Barajas → Casa Campo)** | 9.41 ms | **3.72 ms (2.5× más rápido)** |
| **ALT (Barajas → Casa Campo)** | 2.56 ms | **1.06 ms (2.4× más rápido)** |
| **CH (Barajas → Casa Campo)** | 200 µs | **51 µs (3.9× más rápido · ~19.600 rutas/s)** |
| **Suite completa (5 motores × Madrid)** | 450 ms (Node) + 0.6 s (pytest) | **140 ms (Rust nativo) + 153 ms (Node WASM)** |
| **Aislamiento del host** | `uv` venv + Docker | `cargo` nativo o 100 % Docker (`wasm` y `cli`) |

---

## 4. Decisiones Arquitectónicas Clave (ADRs)

* **ADR-01 a ADR-09:** Mismo formato CSR binario `.wlgraph`, invariante de mayor SCC (Tarjan iterativo en `osm.rs` para evitar *stack overflow* en grafos de 50k nodos), exactitud matemática en grafos dirigidos para los 5 motores, distancias en `f64`, *scrubbing* en GPU a 60 FPS, visualización limpia de arcos 3D ganadores en CH, panel móvil plegable, manifiesto multi-ciudad `cities.json` e i18n EN/ES en vivo.
* **ADR-10 · Toolchain WASM Aislada en Docker e Higiene de Memoria con `.free()`:**
  * La compilación `wasm32-unknown-unknown` + `wasm-bindgen` corre entera dentro de `docker/wasm-builder.Dockerfile`, manteniendo limpio el host sin instalar `rustup` ni `wasm-pack`.
  * En `web/src/engine/worker.js`, cada `WasmRouteOutput` y `WasmXrayOutput` extrae sus `Float32Array` / `Uint32Array` transferibles y llama inmediatamente a `.free()` para liberar la memoria lineal de WASM sin fugas tras miles de consultas.
