/**
 * Lightweight bilingual i18n (English + Spanish) for Waylens.
 * Priority: ?lang=en|es -> localStorage -> browser navigator.language -> 'en'.
 */

const STORAGE_KEY = 'waylens-lang';

export const STRINGS = {
  en: {
    pageTitle: 'Waylens — {city}',
    loadingDefault: 'Loading road network…',
    loadingCity: 'Loading {city} ({mb} MB)…',
    subtitle: 'How modern maps find routes in milliseconds',
    tabSingle: 'Guide 1–5',
    tabRace: 'Duel',
    tabXray: 'X-Ray',
    routeInCity: 'Route in {city}',
    swapTitle: 'Swap origin and destination',
    random: 'Random',
    randomTitle: 'Random route (R)',
    customRouteOption: 'Custom route (A → B pins)',
    prevStep: '← Back',
    nextStep: 'Next: {algo} →',
    nextToDuel: 'Watch Dijkstra vs CH duel →',
    techSummary: 'Show formula & technical details',
    techStats: 'Nodes: {nodes} ({pct}% of {city}) · Edges: {edges} · CPU: {cpu}',
    techShortcuts: ' · Shortcuts unpacked: {count}',
    raceHead: 'Compare two algorithms',
    raceCaption: 'Run two engines side by side on the same route to see how much less one explores.',
    raceFirst: 'First',
    raceSecond: 'Second',
    raceUnit: 'intersections · {cpu}',
    xrayHead: '{city} backbone (CH)',
    xrayCaption:
      'Slide right to peel away local neighborhood streets and watch the algorithm reveal ring roads, avenues, and highways on its own.',
    benchHead: 'Intersections checked on this route',
    benchHint: 'lower is better',
    benchBase: 'base',
    benchRatio: '{ratio}× fewer',
    footer3d: '3D View',
    footerArcs: 'Extra arcs',
    footerCenter: 'Center A–B',
    mobileMap: '▼ Map',
    mobileGuide: '▲ Guide',
    scoreLabelSingle: 'INTERSECTIONS CHECKED · {algo}',
    scoreRatio: '{ratio}× fewer',
    scoreGap: '{ratio}× gap',
    scoreXrayTitle: 'CH BACKBONE · {city}',
    scoreNodesUnit: '{n} nodes',
    scoreShortcutsUnit: '{n} shortcuts',
    scrubSingle: '{algo} · {cur} / {max} nodes',
    scrubDone: 'DONE ✓',
    scrubSearching: 'Searching…',
    scrubXrayLeft: 'X-Ray mode',
    scrubXrayRight: 'Drag slider to filter road hierarchy',
    barHintHtml: 'Click map: move <span class="tag-a">A</span>/<span class="tag-b">B</span>',
    pinOrigin: 'A · Origin',
    pinDest: 'B · Dest',
    playTitle: 'Play / Pause (Space)',
    restartTitle: 'Replay animation',
  },
  es: {
    pageTitle: 'Waylens — {city}',
    loadingDefault: 'Cargando mapa de calles…',
    loadingCity: 'Cargando {city} ({mb} MB)…',
    subtitle: 'Cómo calculan rutas los mapas en milisegundos',
    tabSingle: 'Guía 1–5',
    tabRace: 'Duelo',
    tabXray: 'Rayos X',
    routeInCity: 'Ruta en {city}',
    swapTitle: 'Invertir origen y destino',
    random: 'Azar',
    randomTitle: 'Ruta aleatoria (R)',
    customRouteOption: 'Ruta personalizada (pines A → B)',
    prevStep: '← Anterior',
    nextStep: 'Siguiente: {algo} →',
    nextToDuel: 'Ver duelo Dijkstra vs CH →',
    techSummary: 'Ver fórmula y detalles técnicos',
    techStats: 'Nodos: {nodes} ({pct}% de {city}) · Aristas: {edges} · CPU: {cpu}',
    techShortcuts: ' · Shortcuts desempaquetados: {count}',
    raceHead: 'Comparar dos algoritmos',
    raceCaption:
      'Lanza dos algoritmos a la vez sobre la misma ruta para ver cuánto menos explora uno frente al otro.',
    raceFirst: 'Primero',
    raceSecond: 'Segundo',
    raceUnit: 'cruces · {cpu}',
    xrayHead: 'Esqueleto de {city} (CH)',
    xrayCaption:
      'Desliza hacia la derecha para borrar las calles pequeñas de barrio y ver cómo el algoritmo descubre por sí solo las circunvalaciones, grandes avenidas y autovías.',
    benchHead: 'Cruces mirados en esta ruta',
    benchHint: 'menos es mejor',
    benchBase: 'base',
    benchRatio: '{ratio}× menos',
    footer3d: 'Vista 3D',
    footerArcs: 'Atajos extra',
    footerCenter: 'Centrar A–B',
    mobileMap: '▼ Mapa',
    mobileGuide: '▲ Guía',
    scoreLabelSingle: 'CRUCES MIRADOS · {algo}',
    scoreRatio: '{ratio}× menos',
    scoreGap: '{ratio}× diferencia',
    scoreXrayTitle: 'ESQUELETO CH · {city}',
    scoreNodesUnit: '{n} cruces',
    scoreShortcutsUnit: '{n} atajos',
    scrubSingle: '{algo} · {cur} / {max} cruces',
    scrubDone: 'LISTO ✓',
    scrubSearching: 'Buscando…',
    scrubXrayLeft: 'Modo Rayos X',
    scrubXrayRight: 'Mueve el deslizador para filtrar calles',
    barHintHtml: 'Clic en mapa: mover <span class="tag-a">A</span>/<span class="tag-b">B</span>',
    pinOrigin: 'A · Origen',
    pinDest: 'B · Destino',
    playTitle: 'Reproducir / Pausar (Espacio)',
    restartTitle: 'Ver de nuevo',
  },
};

export function detectInitialLang() {
  try {
    const urlLang = new URLSearchParams(window.location.search).get('lang');
    if (urlLang === 'en' || urlLang === 'es') return urlLang;
    const saved = window.localStorage?.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'es') return saved;
  } catch {
    // ignore storage/URL errors in restricted contexts
  }
  const nav = (navigator.language || 'en').toLowerCase();
  return nav.startsWith('es') ? 'es' : 'en';
}

export function saveLang(lang) {
  try {
    window.localStorage?.setItem(STORAGE_KEY, lang);
  } catch {
    // ignore
  }
}

export function t(lang, key, vars = {}) {
  const dict = STRINGS[lang] || STRINGS.en;
  let str = dict[key] ?? STRINGS.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}

export function formatInt(lang, n) {
  return Math.round(n).toLocaleString(lang === 'es' ? 'es-ES' : 'en-US');
}
