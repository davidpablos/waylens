# Waylens

**Inside modern map routing.** Visualizador interactivo en WebGL2 a 60 FPS para comparar cómo resuelven rutas sobre el mapa real de **Madrid (OpenStreetMap)** cinco algoritmos exactos —desde **Dijkstra (1959)** hasta **Contraction Hierarchies (2008)**, la técnica detrás de los motores de mapas modernos que enrutan en microsegundos.

* **100 % gratuito y sin API keys:** Datos de OpenStreetMap + teselas vectoriales oscuras de OpenFreeMap + cómputo 100 % en el navegador (Web Worker).
* **5 algoritmos exactos verificados entre sí:** `Dijkstra`, `A*`, `Bidirectional A*` (potencial consistente), `ALT` (12 faros perimetrales) y `Contraction Hierarchies` (con desempaquetado recursivo de atajos y arcos 3D).
* **Modos de análisis:**
  * **Guía 1–5:** recorrido paso a paso en español claro sobre la misma ruta (de Dijkstra a Contraction Hierarchies), con contador en vivo de cruces mirados, leyendas visuales y detalles técnicos desplegables.
  * **Duelo:** enfrenta dos motores simultáneamente sobre la misma ruta con *timeline scrubber* sincronizado en GPU (ej. **Dijkstra vs. CH**: 32.922 cruces frente a 331).
  * **Rayos X:** filtra Madrid por rango de contracción para ver emerger la M-30, la Castellana y los atajos 3D jerárquicos.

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

---

## Reconstruir el mapa de Madrid (Pipeline Python aislado)

El preprocesador offline extrae la red viaria de OpenStreetMap, calcula los 12 faros ALT y construye la jerarquía de Contraction Hierarchies acelerada con **Numba** (`~1.2 s` tras la descarga inicial).

### Con `uv` (entorno virtual aislado en `pipeline/.venv`)

```bash
cd pipeline
uv sync --python 3.12
uv run pytest -v
uv run waylens-build --city madrid --landmarks 12 --out-dir ../data
```

### Con Docker (totalmente aislado)

```bash
docker compose --profile pipeline run --rm pipeline
```

---

## Tests de exactitud

Verifican que los 5 algoritmos devuelven exactamente el mismo tiempo óptimo y que todos los shortcuts desempaquetados por CH corresponden a calles reales de Madrid:

```bash
# Motor JS sobre el grafo real de Madrid (5 presets + 25 rutas aleatorias)
node --test tests/*.test.mjs

# Pipeline Python (ALT admisibilidad + CH exactitud + formato binario)
cd pipeline && uv run pytest -v
```

---

## Atajos de teclado

| Tecla | Acción |
| :--- | :--- |
| `1` – `5` | Saltar directamente a Dijkstra, A\*, Bi-A\*, ALT o CH |
| `←` / `→` | Paso anterior / siguiente en la **Guía 1–5** |
| `Espacio` | Reproducir / pausar la animación |
| `R` | Generar ruta aleatoria en Madrid |
| Clic / Arrastrar | Fijar o mover los pines **A · Origen** y **B · Destino** |

---

## Documentación técnica y aprendizaje

Todas las decisiones arquitectónicas, el formato binario `.wlgraph`, las demostraciones matemáticas de los 5 algoritmos y los detalles de WebGL2 están documentados en [**docs/ARCHITECTURE.md**](docs/ARCHITECTURE.md).
