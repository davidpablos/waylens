"""Curated city definitions for Waylens offline pipeline.

Add a new entry to CITY_CONFIGS to give any city custom iconic routes,
or use `waylens-build --custom-id ... --lat ... --lon ...` without editing code.
"""

from __future__ import annotations

CITY_CONFIGS: dict[str, dict] = {
    "madrid": {
        "name": "Madrid",
        "country": "Spain",
        "center": (40.4230, -3.6920),
        "dist_m": 10500,
        "initial_view": {"lon": -3.6920, "lat": 40.4230, "zoom": 12.1, "pitch": 0, "bearing": 0},
        "presets": [
            {
                "id": "sol-bernabeu",
                "name": "Puerta del Sol → Santiago Bernabéu",
                "subtitle": "Eje clásico Norte por el Paseo de la Castellana",
                "from": [-3.7035, 40.4169],
                "to": [-3.6883, 40.4530],
            },
            {
                "id": "barajas-casa-campo",
                "name": "Aeropuerto Barajas → Casa de Campo",
                "subtitle": "Cruce completo Este–Oeste por M-30/A-2 (CH brilla)",
                "from": [-3.5915, 40.4675],
                "to": [-3.7605, 40.4150],
            },
            {
                "id": "vallecas-moncloa",
                "name": "Vallecas → Ciudad Universitaria",
                "subtitle": "Diagonal urbana atravesando toda la almendra central",
                "from": [-3.6370, 40.3820],
                "to": [-3.7275, 40.4438],
            },
            {
                "id": "plaza-mayor-retiro",
                "name": "Plaza Mayor → Parque del Retiro",
                "subtitle": "Laberinto de calles de sentido único en el centro histórico",
                "from": [-3.7074, 40.4154],
                "to": [-3.6790, 40.4148],
            },
            {
                "id": "chamartin-madrid-rio",
                "name": "Estación Chamartín → Matadero / Madrid Río",
                "subtitle": "Arteria Norte–Sur cruzando toda la ciudad",
                "from": [-3.6824, 40.4721],
                "to": [-3.6975, 40.3917],
            },
        ],
    },
    "barcelona": {
        "name": "Barcelona",
        "country": "Spain",
        "center": (41.3920, 2.1650),
        "dist_m": 8500,
        "initial_view": {"lon": 2.1650, "lat": 41.3920, "zoom": 12.4, "pitch": 0, "bearing": 0},
        "presets": [
            {
                "id": "catalunya-sagrada",
                "name": "Plaça de Catalunya → Sagrada Família",
                "subtitle": "Cuadrícula del Eixample con calles de sentido único",
                "from": [2.1700, 41.3870],
                "to": [2.1744, 41.4036],
            },
            {
                "id": "camp-nou-forum",
                "name": "Camp Nou → Parc del Fòrum",
                "subtitle": "Travesía completa Oeste–Este por Diagonal y Rondas",
                "from": [2.1228, 41.3809],
                "to": [2.2205, 41.4102],
            },
            {
                "id": "barceloneta-tibidabo",
                "name": "La Barceloneta → Vall d'Hebron",
                "subtitle": "Del mar hacia el norte atravesando toda la ciudad",
                "from": [2.1895, 41.3794],
                "to": [2.1426, 41.4278],
            },
            {
                "id": "sants-glories",
                "name": "Estació de Sants → Glòries",
                "subtitle": "Eje rápido urbano entre nodos ferroviarios",
                "from": [2.1407, 41.3791],
                "to": [2.1870, 41.4034],
            },
        ],
    },
    "paris": {
        "name": "París",
        "country": "France",
        "center": (48.8566, 2.3522),
        "dist_m": 8500,
        "initial_view": {"lon": 2.3522, "lat": 48.8566, "zoom": 12.3, "pitch": 0, "bearing": 0},
        "presets": [
            {
                "id": "eiffel-bastille",
                "name": "Torre Eiffel → Place de la Bastille",
                "subtitle": "Cruce clásico Oeste–Este siguiendo el Sena",
                "from": [2.2945, 48.8584],
                "to": [2.3692, 48.8531],
            },
            {
                "id": "defense-vincennes",
                "name": "La Défense → Porte de Vincennes",
                "subtitle": "Gran eje histórico y Boulevard Périphérique",
                "from": [2.2418, 48.8918],
                "to": [2.4110, 48.8470],
            },
            {
                "id": "montmartre-montparnasse",
                "name": "Montmartre → Montparnasse",
                "subtitle": "Eje Norte–Sur cruzando los puentes del Sena",
                "from": [2.3431, 48.8867],
                "to": [2.3219, 48.8422],
            },
        ],
    },
    "manhattan": {
        "name": "Manhattan",
        "country": "USA",
        "center": (40.7580, -73.9855),
        "dist_m": 7500,
        "initial_view": {"lon": -73.9855, "lat": 40.7580, "zoom": 12.4, "pitch": 0, "bearing": 0},
        "presets": [
            {
                "id": "wall-st-central-park",
                "name": "Wall Street → Central Park North",
                "subtitle": "Avenidas unidireccionales de sur a norte",
                "from": [-74.0094, 40.7069],
                "to": [-73.9580, 40.7968],
            },
            {
                "id": "times-sq-brooklyn-bridge",
                "name": "Times Square → Brooklyn Bridge",
                "subtitle": "Midtown hacia Lower Manhattan",
                "from": [-73.9855, 40.7580],
                "to": [-73.9969, 40.7061],
            },
        ],
    },
}
