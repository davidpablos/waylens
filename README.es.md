> [English](README.md) · **Español**

# Waylens

**Inside modern map routing.** Visualizador interactivo en WebGL2 a 60 FPS para comparar cómo resuelven rutas sobre mapas reales de **OpenStreetMap** (empezando por **Madrid**) cinco algoritmos exactos —desde **Dijkstra (1959)** hasta **Contraction Hierarchies (2008)**, la técnica detrás de los motores de mapas modernos que enrutan en microsegundos.

🌐 **Demo en vivo:** https://davidpablos.github.io/waylens/ *(escritorio y móvil, EN / ES)*

* **100 % gratuito y sin API keys:** Datos de OpenStreetMap + teselas vectoriales oscuras de OpenFreeMap + cómputo 100 % en el navegador (Web Worker).
* **5 algoritmos exactos verificados entre sí:** `Dijkstra`, `A*`, `Bidirectional A*` (potencial consistente), `ALT` (12 faros perimetrales) y `Contraction Hierarchies` (con desempaquetado recursivo de atajos y arcos 3D).
* **Modos de análisis:**
  * **Guía 1–5:** recorrido paso a paso en español o inglés sobre la misma ruta (de Dijkstra a Contraction Hierarchies), con contador en vivo de cruces mirados, leyendas visuales y detalles técnicos desplegables.
  * **Duelo:** enfrenta dos motores simultáneamente sobre la misma ruta con *timeline scrubber* sincronizado en GPU (ej. **Dijkstra vs. CH**: 32.922 cruces frente a 331).
  * **Rayos X:** filtra cualquier ciudad por rango de contracción para ver emerger circunvalaciones, grandes avenidas y atajos 3D jerárquicos.

---

## Arranque rápido (aislado del host)

### Opción 1 · Docker (cero dependencias en tu máquina)

```bash
docker compose up --build web
```

Abre `http://localhost:4173`.

### Opción 2 · Local con Node.js (sin `npm install`)

El paquete precompilado de Madrid (`data/madrid.wlgraph.gz`, 5.4 MB) ya está listo:

```bash
node scripts/serve.mjs
```

Abre `http://127.0.0.1:4173`.

### Opción 3 · Despliegue gratuito en GitHub Pages

El repo incluye el workflow `.github/workflows/pages.yml` que ejecuta los tests y publica la app estática automáticamente en cada push a `main`:

1. En GitHub, entra en **Settings → Pages**.
2. En **Build and deployment → Source**, selecciona **GitHub Actions**.
3. En ~30 segundos quedará disponible en `https://davidpablos.github.io/waylens/`.

---

## Añadir nuevas ciudades (sin tocar JavaScript)

Waylens descubre automáticamente cualquier ciudad compilada leyendo `data/cities.json`. Cada vez que ejecutas `waylens-build`, se generan `<ciudad>.wlgraph.gz` + `<ciudad>.meta.json` y se actualiza `data/cities.json` automáticamente — la ciudad aparece al instante en el selector de la cabecera (y soporta enlace directo `?city=<id>&lang=es`).

Los grafos de calles se obtienen de **OpenStreetMap** vía `osmnx` (Overpass API) una sola vez en el preprocesado offline y quedan en caché local; el fondo oscuro vectorial viene de **OpenFreeMap**, que cubre todo el planeta sin API keys.

### Opción A · Ciudades preconfiguradas listas para compilar

En `pipeline/src/waylens_pipeline/cities.py` ya vienen preparadas `madrid`, `barcelona`, `paris` y `manhattan` con rutas icónicas curadas:

```bash
# Con uv (entorno aislado en pipeline/.venv)
cd pipeline
uv sync --python 3.12
uv run waylens-build --city barcelona --out-dir ../data

# O totalmente aislado con Docker
docker compose --profile pipeline run --rm pipeline --city barcelona --out-dir /workspace/data
```

### Opción B · Cualquier ciudad del mundo en 1 comando (sin editar código)

Pasa las coordenadas del centro y el radio en metros (`--dist-m`); Waylens genera automáticamente 3 rutas de cruce y registra la ciudad en `data/cities.json`:

```bash
cd pipeline
uv run waylens-build \
  --custom-id sevilla \
  --name "Sevilla" \
  --country "Spain" \
  --lat 37.3891 \
  --lon -5.9845 \
  --dist-m 7000 \
  --out-dir ../data
```

### Opción C · Ciudad con rutas icónicas propias

1. Añade una entrada en `CITY_CONFIGS` dentro de `pipeline/src/waylens_pipeline/cities.py` (coordenadas `center`, radio `dist_m`, vista inicial y lista `presets` con coordenadas `[lon, lat]`).
2. Ejecuta `uv run waylens-build --city <tu-ciudad> --out-dir ../data`.
3. Recarga la web y elige tu ciudad en el desplegable superior.

### Guía rápida para calibrar el tamaño (`--dist-m` y `--landmarks`)

| Tipo de ciudad | `--dist-m` recomendado | Nodos aprox. | Tamaño `.wlgraph.gz` | Tiempo ALT + CH |
| :--- | ---: | ---: | ---: | ---: |
| Ciudad mediana (Bilbao, Sevilla, Valencia) | `6000` – `7500` m | 10k – 20k | 1.5 – 3.5 MB | ~0.5 s |
| Gran capital (Madrid, Barcelona, París) | `8500` – `10500` m | 25k – 40k | 4.0 – 6.0 MB | ~1.2 s |
| Megaciudad / área metropolitana | `12000` – `15000` m | 50k – 90k | 8.0 – 14 MB | ~3 – 5 s |

> Consejo: mantén `--landmarks 12` (por defecto); subir a 16 apenas mejora ALT y añade ~30 % de tamaño al binario.

---

## Tests de exactitud

Verifican que los 5 algoritmos devuelven exactamente el mismo tiempo óptimo y que todos los shortcuts desempaquetados por CH corresponden a calles reales:

```bash
# Motor JS sobre el grafo real de Madrid (presets + 25 rutas aleatorias + manifiesto)
node --test tests/*.test.mjs

# Pipeline Python (ALT admisibilidad + CH exactitud + formato binario + manifiesto)
cd pipeline && uv run pytest -v
```

---

## Atajos de teclado

| Tecla | Acción |
| :--- | :--- |
| `1` – `5` | Saltar directamente a Dijkstra, A\*, Bi-A\*, ALT o CH |
| `←` / `→` | Paso anterior / siguiente en la **Guía 1–5** |
| `Espacio` | Reproducir / pausar la animación |
| `R` | Generar ruta aleatoria |
| Clic / Arrastrar | Fijar o mover los pines **A · Origen** y **B · Destino** |

---

## Documentación técnica y aprendizaje

Todas las decisiones arquitectónicas (ADR-01 a ADR-09), el formato binario `.wlgraph`, las demostraciones matemáticas de los 5 algoritmos y los detalles de WebGL2 están documentados en [**docs/ARCHITECTURE.es.md**](docs/ARCHITECTURE.es.md) (versión en inglés: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
