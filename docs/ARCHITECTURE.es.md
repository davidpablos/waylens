> [English](ARCHITECTURE.md) · **Español**

# Arquitectura de Waylens — Guía Técnica y ADRs

> Este documento está diseñado para **aprender**: explica no solo *qué* hace cada pieza de Waylens, sino *por qué* se eligió cada estructura de datos, cada fórmula matemática y cada decisión de rendimiento.

---

## 1. Visión General (Separación Offline vs. Navegador)

Waylens funciona **100 % en el cliente sin APIs de pago ni servidor de cálculo**, separando el trabajo en dos fases:

```mermaid
flowchart LR
  OSM["OpenStreetMap (Ciudad)"] -->|"pipeline/ (Python + Numba)"| BIN["data/<ciudad>.wlgraph.gz (~5 MB)"]
  BIN -->|"fetch + DecompressionStream"| WORKER["Web Worker (5 motores en TypedArrays)"]
  WORKER -->|"Transferable Float32Array (zero-copy)"| GPU["MapLibre GL + Custom WebGL2 Layer (60 FPS)"]
  GPU --> UI["Interfaz Cartográfica Responsive (EN / ES)"]
```

| Fase | Dónde corre | Qué hace | Tiempo |
| :--- | :--- | :--- | :--- |
| **Offline (Pipeline)** | Python 3.12 (`uv` venv o Docker) | Extrae OSM, limpia SCC, precalcula 12 faros ALT y construye Contraction Hierarchies con Numba | ~1.2 s (con caché OSM) |
| **Online (Runtime)** | Navegador (Web Worker + WebGL2) | Parsea `.wlgraph.gz` en memoria contigua, ejecuta los 5 algoritmos exactos y dibuja frentes de onda + arcos 3D en GPU | ~0.2–10 ms / consulta |

---

## 2. Estructura del Repositorio

```text
waylens/
├── .github/workflows/pages.yml      # Ejecuta tests y despliega la web estática en GitHub Pages
├── pipeline/                        # Preprocesador offline aislado (uv virtualenv / Docker)
│   ├── pyproject.toml               # Dependencias exactas (osmnx, networkx, numpy, numba, scipy)
│   ├── Dockerfile                   # Contenedor opcional para ejecutar el pipeline sin instalar nada en host
│   ├── src/waylens_pipeline/
│   │   ├── cities.py                # Catálogo editable de ciudades preconfiguradas y rutas icónicas
│   │   ├── osm.py                   # Descarga OSMnx, componente fuertemente conexa (SCC) y tiempos de viaje
│   │   ├── alt.py                   # Selección de 12 faros perimetrales + 24 Dijkstras en Numba
│   │   ├── ch.py                    # Contraction Hierarchies (edge pool + witness search + verificador) en Numba
│   │   ├── format.py                # Serializador y lector del formato binario .wlgraph (v1)
│   │   └── build_city.py            # CLI `waylens-build`: compila presets o ciudades custom y actualiza cities.json
│   └── tests/
│       └── test_pipeline.py         # Tests pytest: ALT, CH, formato binario y manifiesto multi-ciudad
├── data/
│   ├── cities.json                  # Manifiesto auto-actualizado con las ciudades disponibles para la web
│   ├── madrid.wlgraph.gz            # Paquete binario precompilado de Madrid (34.371 nodos, 67.073 aristas)
│   └── madrid.meta.json             # Vista inicial, estadísticas verificadas y 5 rutas icónicas de Madrid
├── web/                             # Frontend puro ES Modules (cero paso de build, cero npm)
│   ├── index.html                   # Panel izquierdo en escritorio + panel inferior plegable en móvil
│   ├── styles/main.css              # Diseño instrumento cartográfico suizo (carbón mate, líneas 1px, IBM Plex)
│   └── src/
│       ├── app.js                   # Controlador: Guía 1–5, auto-encuadre A–B, 2D→3D, Duelo, Rayos X y móvil
│       ├── ui/
│       │   ├── i18n.js              # Internacionalización EN / ES en vivo y formato numérico local
│       │   └── algoInfo.js          # Textos didácticos bilingües, leyendas y detalles técnicos desplegables
│       ├── viz/waylensLayer.js      # Custom Layer WebGL2 (frentes de onda, arcos 3D CH ganadores/extra, X-Ray)
│       └── engine/
│           ├── heap.js              # Binary Min-Heap tipado (Float64Array + Uint32Array, cero GC)
│           ├── graph.js             # Lector zero-copy de .wlgraph + proyección Web Mercator + snap
│           ├── algorithms.js        # Los 5 motores exactos: Dijkstra, A*, Bi-A*, ALT y CH (con punto de encuentro)
│           └── worker.js            # Web Worker: aísla cómputo y transfiere buffers zero-copy
├── tests/
│   └── engine.test.mjs              # Suite `node --test`: valida exactitud de los 5 motores sobre Madrid real
├── scripts/
│   └── serve.mjs                    # Servidor estático mínimo en Node.js (sin dependencias externas)
├── Dockerfile                       # Imagen ligera (node:22-alpine) para la web
├── compose.yml                      # Orquestación Docker (`web` + perfil opcional `pipeline`)
└── docs/
    ├── ARCHITECTURE.md              # Versión en inglés
    └── ARCHITECTURE.es.md           # Este documento (Español)
```

---

## 3. Decisiones Arquitectónicas (ADRs)

### ADR-01 · Formato binario `.wlgraph` (CSR) frente a JSON/GeoJSON
* **Problema:** Un grafo de 34.371 nodos + 67.073 aristas + 12 tablas ALT + 162.939 aristas CH en JSON pesaría >60 MB y tardaría segundos en parsearse con `JSON.parse`, disparando el Garbage Collector.
* **Decisión:** Formato binario plano little-endian (`magic = "WLGR"`, header de 64 bytes + arrays alineados a 4 bytes) comprimido con gzip (`5.39 MB`).
* **Por qué CSR (Compressed Sparse Row):** Los vecinos de un nodo `u` viven contiguos en `fwdTo[fwdOffsets[u] .. fwdOffsets[u+1]]`. En JavaScript esto permite mapear vistas `Uint32Array` / `Float32Array` directamente sobre el `ArrayBuffer` **sin copiar memoria**, mejorando la localidad de caché L1/L2.

### ADR-02 · Componente Fuertemente Conexa (SCC) más grande
* **Problema:** En OpenStreetMap hay calles de sentido único que entran en zonas sin salida o isletas desconectadas en el borde del recorte.
* **Decisión:** En `osm.py` conservamos únicamente la mayor *Strongly Connected Component*.
* **Beneficio:** Garantiza que **cualquier par de clics `(A, B)`** tiene ruta válida en ambos sentidos y que todas las distancias de los faros ALT son finitas.

### ADR-03 · Por qué `Numba` en Python para el pipeline offline
* **Problema:** Construir Contraction Hierarchies implica decenas de miles de *witness searches* locales. En Python puro tardaría minutos.
* **Decisión:** Escribir los bucles internos (`dijkstra_all`, `_witness_search`, `_build_ch_numba`) con `@njit` sobre arrays planos de `numpy` y un *edge pool* enlazado (`out_head/out_next`).
* **Resultado real en Madrid:**
  * 24 árboles SSSP para 12 faros ALT: **0.30 s**
  * Construcción completa de Contraction Hierarchies (95.866 shortcuts): **0.86 s**

### ADR-04 · Exactitud matemática de los 5 algoritmos sobre un grafo dirigido
Cada algoritmo implementa las condiciones exactas de la literatura para grafos **dirigidos** (donde el tiempo de `A → B` difiere de `B → A` por sentidos únicos):

1. **Dijkstra (1959):** Expande por `g(u)`. Línea base exacta.
2. **A\* (1968):** Usa heurística geodésica $h(u, t) = \text{haversine}(u, t) / v_{\max}$. En `osm.py` calculamos $v_{\max} = \max_{(u,v)} (\text{haversine}(u,v) / w(u,v)) \times 1.005$, garantizando admisibilidad y consistencia al 100 %.
3. **A\* Bidireccional (Potencial Consistente):** Usamos la función de potencial promedio de Goldberg & Harrelson:
   $$p_f(u) = \frac{1}{2}\big(h(u, t) - h(s, u)\big), \qquad p_b(u) = -p_f(u)$$
   Al reescribir las aristas con pesos reducidos no negativos $w'(u,v) = w(u,v) - p_f(u) + p_f(v) \ge 0$, el algoritmo equivale exactamente a un Dijkstra bidireccional sobre pesos no negativos y para con certeza cuando $\text{top}_F + \text{top}_B \ge \text{best} + p_f(t) - p_f(s)$.
4. **ALT (Landmarks + Desigualdad Triangular):** Precalcula **ambas** tablas por cada faro $L_k$: $d(L_k, v)$ (grafo directo) y $d(v, L_k)$ (grafo invertido):
   $$h_{\text{ALT}}(u, t) = \max_{k} \max\Big(0,\; d(L_k, t) - d(L_k, u),\; d(u, L_k) - d(t, L_k)\Big)$$
   El máximo de heurísticas consistentes es consistente, por lo que A\* con $h_{\text{ALT}}$ es exacto y comprime la búsqueda ~5.6× en Madrid.
5. **Contraction Hierarchies (Geisberger et al., 2008):**
   * **Ordenación *lazy*:** Prioridad $2 \cdot \text{edge\_diff} + \text{contracted\_neighbors} + \text{level}$ actualizada perezosamente en un min-heap.
   * **Witness search acotado:** Limitar la búsqueda local (`max_settled = 75`) es **siempre 100 % exacto** (en el peor caso añade algún shortcut redundante, pero jamás omite uno necesario).
   * **Desempaquetado recursivo sin tabla extra:** Al contraer `mid` creando `(u → v)`, sabemos que `rank[mid] < rank[u]` y `rank[mid] < rank[v]`, así que `(u → mid)` vive siempre en `chBwd[mid]` y `(mid → v)` en `chFwd[mid]`, sin poder ser sobrescritas nunca después.
   * **Consultas en microsegundos (`~200–390 µs`):** Arrays con *timestamp* (`stampF`, `stampB`) en `RoutingScratch` evitan limpiar `O(N)` posiciones en cada consulta.

### ADR-05 · Por qué `Float64Array` en `distF / distB` aunque el archivo guarde `float32`
* **Lección aprendida en los tests:** El heap binario almacena claves en `Float64Array`. Cuando `distF` era `Float32Array`, un camino de ~500 s sufría redondeo de `float32` (~`6e-5`), haciendo que `d > distF[u] + 1e-6` descartase nodos válidos. Cambiar `distF / distB` a `Float64Array` (~270 KB extra en RAM) eliminó el problema por completo.

### ADR-06 · Animación y *Scrubbing* a 60 FPS en GPU (WebGL2)
* El Web Worker construye un único `Float32Array` plano con todas las aristas exploradas ya proyectadas a Web Mercator `[0, 1]` y lo transfiere *zero-copy* a la GPU una sola vez.
* Arrastrar la barra de tiempo actualiza un único `uniform float uCurrentStep` (`if (aStep > uCurrentStep) discard;`), logrando 60 FPS constantes con frente de onda luminoso.
* La ruta óptima usa la capa nativa `line` de MapLibre (`line-join: round`, `line-cap: round`) para evitar muescas en rotondas y giros cerrados, mientras WebGL2 renderiza ondas y arcos parabólicos 3D de CH.

### ADR-07 · Aislamiento del Host y Cero Paso de Build en Web
* **Python:** Aislado en `pipeline/.venv` mediante `uv` (CPython 3.12) y reproducible mediante `pipeline/Dockerfile`.
* **Web:** ES Modules nativos + MapLibre GL JS + OpenFreeMap Dark (teselas vectoriales OSM 100 % gratuitas sin API key). No requiere `npm install` ni bundler, y funciona en local (`node scripts/serve.mjs`), Docker (`docker compose up web`) y GitHub Pages.

### ADR-08 · Diseño Visual Pedagógico y Soporte Móvil Responsive
* **Un solo panel izquierdo (escritorio) + panel inferior plegable (móvil `<= 768px`):** Mantiene >75 % de la pantalla libre para el mapa, encuadra automáticamente **A** y **B** según el tamaño de pantalla y oculta las fórmulas tras un `<details>` desplegable.
* **Separación visual en CH (cero telarañas):** La capa de suelo de CH registra únicamente calles reales locales alrededor de `A` y `B`, mostrando por defecto solo los arcos 3D ganadores (con botón opcional `Atajos extra`) e inclinando automáticamente de 2D (pasos 1–4) a 3D en el paso 5.

### ADR-09 · Extensibilidad Multi-Ciudad (`data/cities.json`) e i18n Bilingüe
* `waylens-build` registra automáticamente cualquier preset o ciudad `--custom-id` en `data/cities.json`, desacoplando por completo el frontend.
* Las URLs de datos se resuelven de forma relativa a `window.location.href` (`resolveAssetUrl`) para funcionar igual en `/` y en subrutas de GitHub Pages (`/waylens/`).
* El conmutador en vivo `EN / ES` (`web/src/ui/i18n.js`) traduce interfaz, leyendas, pines, números y fichas sin recargar la página.

---

## 4. Resultados Reales Medidos en Madrid

Ruta de referencia: **Aeropuerto Barajas → Casa de Campo** (`28 min 53 s`, `19.2 km`) sobre `34.371` nodos y `67.073` aristas dirigidas:

| Algoritmo | Nodos asentados | Cómputo CPU (JS Worker) | Reducción de nodos vs. Dijkstra |
| :--- | ---: | ---: | ---: |
| **Dijkstra** | 32.922 | ~4.7 ms | 1.0× |
| **A\*** (Haversine) | 28.775 | ~9.7 ms | 1.1× |
| **Bi-A\*** (Consistente) | 14.698 | ~9.4 ms | 2.2× |
| **ALT** (12 faros) | 5.894 | ~2.6 ms | 5.6× |
| **Contraction Hierarchies** | **331** | **~200 µs** | **99.5×** |

> Todos los algoritmos devuelven exactamente el mismo tiempo óptimo (`28 min 53 s`) y la misma ruta desempaquetada calle a calle, verificado automáticamente por `tests/engine.test.mjs`.
