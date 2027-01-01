//! Curated city definitions for `waylens-build` (mirrors the Python branch catalog).

pub struct PresetSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub name_en: &'static str,
    pub subtitle: &'static str,
    pub from: [f32; 2],
    pub to: [f32; 2],
}

pub struct CityConfig {
    pub id: &'static str,
    pub name: &'static str,
    pub country: &'static str,
    pub center: (f64, f64), // (lat, lon)
    pub dist_m: u32,
    pub zoom: f32,
    pub presets: &'static [PresetSpec],
}

const MADRID_PRESETS: &[PresetSpec] = &[
    PresetSpec {
        id: "sol-bernabeu",
        name: "Puerta del Sol → Santiago Bernabéu",
        name_en: "Puerta del Sol → Santiago Bernabéu",
        subtitle: "Eje clásico Norte por el Paseo de la Castellana",
        from: [-3.7035, 40.4169],
        to: [-3.6883, 40.4530],
    },
    PresetSpec {
        id: "barajas-casa-campo",
        name: "Aeropuerto Barajas → Casa de Campo",
        name_en: "Barajas Airport → Casa de Campo",
        subtitle: "Cruce completo Este–Oeste por M-30/A-2 (CH brilla)",
        from: [-3.5915, 40.4675],
        to: [-3.7605, 40.4150],
    },
    PresetSpec {
        id: "vallecas-moncloa",
        name: "Vallecas → Ciudad Universitaria",
        name_en: "Vallecas → Ciudad Universitaria",
        subtitle: "Diagonal urbana atravesando toda la almendra central",
        from: [-3.6370, 40.3820],
        to: [-3.7275, 40.4438],
    },
    PresetSpec {
        id: "plaza-mayor-retiro",
        name: "Plaza Mayor → Parque del Retiro",
        name_en: "Plaza Mayor → Retiro Park",
        subtitle: "Laberinto de calles de sentido único en el centro histórico",
        from: [-3.7074, 40.4154],
        to: [-3.6790, 40.4148],
    },
    PresetSpec {
        id: "chamartin-madrid-rio",
        name: "Estación Chamartín → Matadero / Madrid Río",
        name_en: "Chamartín Station → Madrid Río",
        subtitle: "Arteria Norte–Sur cruzando toda la ciudad",
        from: [-3.6824, 40.4721],
        to: [-3.6975, 40.3917],
    },
];

const BARCELONA_PRESETS: &[PresetSpec] = &[
    PresetSpec {
        id: "catalunya-sagrada",
        name: "Plaça de Catalunya → Sagrada Família",
        name_en: "Plaça de Catalunya → Sagrada Família",
        subtitle: "Cuadrícula del Eixample con calles de sentido único",
        from: [2.1700, 41.3870],
        to: [2.1744, 41.4036],
    },
    PresetSpec {
        id: "camp-nou-forum",
        name: "Camp Nou → Parc del Fòrum",
        name_en: "Camp Nou → Parc del Fòrum",
        subtitle: "Travesía completa Oeste–Este por Diagonal y Rondas",
        from: [2.1228, 41.3809],
        to: [2.2205, 41.4102],
    },
    PresetSpec {
        id: "barceloneta-vall-hebron",
        name: "La Barceloneta → Vall d'Hebron",
        name_en: "La Barceloneta → Vall d'Hebron",
        subtitle: "Del mar hacia el norte atravesando toda la ciudad",
        from: [2.1895, 41.3794],
        to: [2.1426, 41.4278],
    },
];

const PARIS_PRESETS: &[PresetSpec] = &[
    PresetSpec {
        id: "eiffel-bastille",
        name: "Torre Eiffel → Place de la Bastille",
        name_en: "Eiffel Tower → Place de la Bastille",
        subtitle: "Cruce clásico Oeste–Este siguiendo el Sena",
        from: [2.2945, 48.8584],
        to: [2.3692, 48.8531],
    },
    PresetSpec {
        id: "defense-vincennes",
        name: "La Défense → Porte de Vincennes",
        name_en: "La Défense → Porte de Vincennes",
        subtitle: "Gran eje histórico y Boulevard Périphérique",
        from: [2.2418, 48.8918],
        to: [2.4110, 48.8470],
    },
];

const MANHATTAN_PRESETS: &[PresetSpec] = &[
    PresetSpec {
        id: "wall-st-central-park",
        name: "Wall Street → Central Park North",
        name_en: "Wall Street → Central Park North",
        subtitle: "Avenidas unidireccionales de sur a norte",
        from: [-74.0094, 40.7069],
        to: [-73.9580, 40.7968],
    },
    PresetSpec {
        id: "times-sq-brooklyn-bridge",
        name: "Times Square → Brooklyn Bridge",
        name_en: "Times Square → Brooklyn Bridge",
        subtitle: "Midtown hacia Lower Manhattan",
        from: [-73.9855, 40.7580],
        to: [-73.9969, 40.7061],
    },
];

pub const CITIES: &[CityConfig] = &[
    CityConfig {
        id: "madrid",
        name: "Madrid",
        country: "Spain",
        center: (40.4230, -3.6920),
        dist_m: 10_500,
        zoom: 12.1,
        presets: MADRID_PRESETS,
    },
    CityConfig {
        id: "barcelona",
        name: "Barcelona",
        country: "Spain",
        center: (41.3920, 2.1650),
        dist_m: 8_500,
        zoom: 12.4,
        presets: BARCELONA_PRESETS,
    },
    CityConfig {
        id: "paris",
        name: "París",
        country: "France",
        center: (48.8566, 2.3522),
        dist_m: 8_500,
        zoom: 12.3,
        presets: PARIS_PRESETS,
    },
    CityConfig {
        id: "manhattan",
        name: "Manhattan",
        country: "USA",
        center: (40.7580, -73.9855),
        dist_m: 7_500,
        zoom: 12.4,
        presets: MANHATTAN_PRESETS,
    },
];

pub fn find_city(id: &str) -> Option<&'static CityConfig> {
    CITIES.iter().find(|c| c.id == id)
}
