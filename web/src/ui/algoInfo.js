/**
 * Bilingual (EN + ES) guided story metadata for Waylens (steps 1 -> 5).
 * Plain language upfront; formulas & CS jargon tucked neatly into optional technical details.
 */

export const ALGO_ORDER = ['dijkstra', 'astar', 'bi_astar', 'alt', 'ch'];

export const ALGO_META = {
  dijkstra: {
    step: 1,
    id: 'dijkstra',
    shortName: 'Dijkstra',
    year: '1959',
    color: '#6488ea',
    en: {
      title: 'Searching blindly',
      fullName: "Dijkstra's Algorithm",
      summary:
        'Expands outward from A in every direction like a ripple, with no idea where B is. It always finds the fastest route, but wastes effort exploring neighborhoods in the opposite direction.',
      takeaway: 'Watch it flood half the city before finally bumping into B.',
      legend: [
        { color: '#6488ea', label: 'Streets explored' },
        { color: '#fff6e0', label: 'Fastest route' },
      ],
      formula: 'priority(u) = elapsed travel time g(u)',
      techNote:
        'Always settles the lowest-cost intersection using a binary min-heap. Guaranteed 100% optimal on non-negative weights, running in O(E log V) without goal direction.',
    },
    es: {
      title: 'Buscar a ciegas',
      fullName: 'Algoritmo de Dijkstra',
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
  },
  astar: {
    step: 2,
    id: 'astar',
    shortName: 'A*',
    year: '1968',
    color: '#2fb39a',
    en: {
      title: 'Using a compass',
      fullName: 'A* · Straight-line Heuristic',
      summary:
        'Now the search knows which direction B lies in a straight line. It tries streets heading toward B first, avoiding the opposite side of the city.',
      takeaway: 'The search leans toward B, though it still fans out on slow urban streets.',
      legend: [
        { color: '#2fb39a', label: 'Streets explored toward B' },
        { color: '#fff6e0', label: 'Fastest route' },
      ],
      formula: 'priority(u) = g(u) + straight_distance(u, B) / v_max',
      techNote:
        'Uses Haversine distance divided by the graph maximum speed (highways). Because it never overestimates true travel time, the heuristic is admissible and guarantees the exact optimum.',
    },
    es: {
      title: 'Usar una brújula',
      fullName: 'A* · Heurística en línea recta',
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
  },
  bi_astar: {
    step: 3,
    id: 'bi_astar',
    shortName: 'Bi-A*',
    year: '2005',
    color: '#4caf7d',
    en: {
      title: 'Meet in the middle',
      fullName: 'Bidirectional A*',
      summary:
        'Instead of searching only from A, it launches two searches at once: one forward from A (green) and one backward from B (terracotta) until they collide in the middle.',
      takeaway: 'Two small ellipses cover far less city area than one big circle.',
      legend: [
        { color: '#4caf7d', label: 'Search from A' },
        { color: '#df6b57', label: 'Search from B' },
        { color: '#f5d78e', label: 'Meeting point' },
      ],
      formula: 'p_f(u) = ½ · (h(u, B) − h(A, u))',
      techNote:
        'Uses Goldberg & Harrelson consistent average potential functions across both the forward and reversed directed graphs so termination is 100% mathematically exact.',
    },
    es: {
      title: 'Quedar a mitad de camino',
      fullName: 'A* Bidireccional',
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
  },
  alt: {
    step: 4,
    id: 'alt',
    shortName: 'ALT',
    year: '2005',
    color: '#e0a82e',
    en: {
      title: 'Guided by 12 landmarks',
      fullName: 'ALT · Landmarks + Triangle Inequality',
      summary:
        'Before the page even loads, we precompute exact travel times from 12 perimeter spots around {city} (gold diamonds). Comparing against those beacons tells the search almost to the second how far B really is.',
      takeaway: 'The glowing gold landmarks squeeze the search into a tight laser corridor.',
      legend: [
        { color: '#e0a82e', label: 'Landmark-guided corridor' },
        { color: '#e0a82e', shape: 'diamond', label: 'Active perimeter beacons' },
      ],
      formula: 'h(u, B) = max_L |d(L, B) − d(L, u)|',
      techNote:
        'Precomputes 24 Dijkstra trees (forward & reverse for one-way streets) from 12 perimeter nodes. The triangle inequality captures highways and detours far tighter than straight-line distance.',
    },
    es: {
      title: 'Guiarse por 12 faros',
      fullName: 'ALT · Landmarks + Desigualdad Triangular',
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
  },
  ch: {
    step: 5,
    id: 'ch',
    shortName: 'CH',
    year: '2008',
    color: '#e85d2a',
    en: {
      title: 'The Google Maps trick',
      fullName: 'Contraction Hierarchies',
      summary:
        'When crossing {city}, you do not think corner by corner: you hop onto a major avenue or ring road and exit near your destination. CH summarizes neighborhoods into shortcuts (the 3D arches): it climbs from A and B, meets at the top, and unpacks the arches into real streets.',
      takeaway: 'Checks barely ~150–350 intersections and leaps across entire districts.',
      legend: [
        { color: '#e85d2a', label: 'Local climb from A' },
        { color: '#94c4fa', label: 'Local climb from B' },
        { color: '#f5d78e', shape: 'arc', label: 'Winning 3D shortcuts' },
      ],
      formula: 'Only ascend edges where rank(v) > rank(u)',
      techNote:
        'Offline preprocessing contracts intersections by importance and injects exact shortcuts via witness search. Queries finish in ~200 µs and recursively unpack each shortcut back to real streets.',
    },
    es: {
      title: 'El truco de Google Maps',
      fullName: 'Contraction Hierarchies',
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
        'En preprocesado contrae nodos por importancia e inyecta shortcuts exactos (witness search). En consulta resuelve la ciudad en ~200 µs y desempaqueta cada atajo recursivamente.',
    },
  },
};

export function getAlgoText(id, lang) {
  const base = ALGO_META[id] || ALGO_META.ch;
  const loc = base[lang] || base.en;
  return { ...base, ...loc };
}
