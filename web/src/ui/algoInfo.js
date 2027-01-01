/**
 * Everyday-Spanish guided story metadata for Waylens (steps 1 -> 5).
 * Plain language upfront; formulas & CS jargon tucked neatly into optional technical details.
 */
export const ALGO_META = {
  dijkstra: {
    step: 1,
    id: 'dijkstra',
    shortName: 'Dijkstra',
    title: 'Buscar a ciegas',
    fullName: 'Algoritmo de Dijkstra',
    year: '1959',
    color: '#6488ea',
    summary:
      'Sale de A probando todas las calles a su alrededor en círculo, sin saber hacia dónde está B. Siempre acierta con la ruta más rápida, pero desperdicia tiempo mirando barrios en dirección contraria.',
    takeaway: 'Fíjate cómo inunda media ciudad antes de tropezar con B.',
    legend: [
      { color: '#6488ea', label: 'Calles que va probando' },
      { color: '#fff6e0', label: 'Ruta más rápida' },
    ],
    formula: 'prioridad(u) = tiempo acumulado g(u)',
    techNote:
      'Expande siempre el cruce con menor tiempo acumulado desde el origen mediante un min-heap. Es el estándar de referencia: 100 % óptimo, pero O(E log V) sin dirección.',
  },
  astar: {
    step: 2,
    id: 'astar',
    shortName: 'A*',
    title: 'Usar una brújula',
    fullName: 'A* · Heurística en línea recta',
    year: '1968',
    color: '#2fb39a',
    summary:
      'Ahora el algoritmo sabe hacia dónde está B en línea recta. Prioriza las calles que se acercan al destino, evitando explorar el lado opuesto de la ciudad.',
    takeaway: 'La mancha se estira hacia B, aunque aún duda en calles urbanas lentas.',
    legend: [
      { color: '#2fb39a', label: 'Calles probadas hacia B' },
      { color: '#fff6e0', label: 'Ruta más rápida' },
    ],
    formula: 'prioridad(u) = g(u) + distancia_recta(u, B) / v_máx',
    techNote:
      'Usa la distancia Haversine dividida por la velocidad máxima del grafo (autovías). Como nunca sobreestima el tiempo real, la heurística es admisible y garantiza el óptimo.',
  },
  bi_astar: {
    step: 3,
    id: 'bi_astar',
    shortName: 'Bi-A*',
    title: 'Quedar a mitad de camino',
    fullName: 'A* Bidireccional',
    year: '2005',
    color: '#4caf7d',
    summary:
      'En lugar de buscar solo desde A, lanza dos búsquedas a la vez: una sale desde A (verde) y otra retrocede desde B (terracota) hasta chocar en un punto intermedio.',
    takeaway: 'Dos manchas pequeñas cubren mucha menos ciudad que una grande.',
    legend: [
      { color: '#4caf7d', label: 'Búsqueda desde A' },
      { color: '#df6b57', label: 'Búsqueda desde B' },
      { color: '#f5d78e', label: 'Punto de encuentro' },
    ],
    formula: 'p_f(u) = ½ · (h(u, B) − h(A, u))',
    techNote:
      'Usa una función de potencial promedio consistente (Goldberg & Harrelson) sobre el grafo directo y el invertido para garantizar que la parada bidireccional es 100 % exacta.',
  },
  alt: {
    step: 4,
    id: 'alt',
    shortName: 'ALT',
    title: 'Guiarse por 12 faros',
    fullName: 'ALT · Landmarks + Desigualdad Triangular',
    year: '2005',
    color: '#e0a82e',
    summary:
      'Antes de abrir la web medimos cuánto se tarda desde 12 puntos fijos en los bordes de {city} (los rombos dorados). Comparando tiempos con esos faros, el algoritmo sabe casi al segundo cuánto falta de verdad.',
    takeaway: 'Los faros iluminados en oro comprimen la búsqueda en un pasillo muy estrecho.',
    legend: [
      { color: '#e0a82e', label: 'Corredor guiado por faros' },
      { color: '#e0a82e', shape: 'diamond', label: 'Faros activos en el borde' },
    ],
    formula: 'h(u, B) = max_L |d(L, B) − d(L, u)|',
    techNote:
      'Precalcula 24 árboles de Dijkstra (ida y vuelta por sentidos únicos) desde 12 nodos perimetrales. La desigualdad triangular captura autovías y desvíos reales mucho mejor que la línea recta.',
  },
  ch: {
    step: 5,
    id: 'ch',
    shortName: 'CH',
    title: 'El truco de Google Maps',
    fullName: 'Contraction Hierarchies',
    year: '2008',
    color: '#e85d2a',
    summary:
      'Cuando cruzas {city} no piensas esquina por esquina: subes a una gran avenida o circunvalación y bajas al final. CH resume barrios en atajos (los arcos 3D): sube desde A y B, se junta arriba y despliega los atajos en calles reales.',
    takeaway: 'Apenas toca ~150–350 cruces y salta distritos enteros por los arcos 3D.',
    legend: [
      { color: '#e85d2a', label: 'Subida local desde A' },
      { color: '#94c4fa', label: 'Subida local desde B' },
      { color: '#f5d78e', shape: 'arc', label: 'Atajos 3D de la ruta' },
    ],
    formula: 'Solo asciende por aristas con rank(v) > rank(u)',
    techNote:
      'En preprocesado contrae 34.371 nodos por importancia e inyecta 95.866 shortcuts exactos (witness search). En consulta resuelve Madrid en ~200 µs y desempaqueta cada atajo recursivamente.',
  },
};

export const ALGO_ORDER = ['dijkstra', 'astar', 'bi_astar', 'alt', 'ch'];
