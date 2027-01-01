"""OpenStreetMap road network extractor via OSMnx with travel times and SCC cleanup."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import networkx as nx
import numpy as np
import osmnx as ox

SPEED_DEFAULTS_KPH: dict[str, tuple[float, int]] = {
    "motorway": (100.0, 4),
    "motorway_link": (60.0, 4),
    "trunk": (85.0, 4),
    "trunk_link": (55.0, 4),
    "primary": (50.0, 3),
    "primary_link": (40.0, 3),
    "secondary": (45.0, 2),
    "secondary_link": (35.0, 2),
    "tertiary": (35.0, 1),
    "tertiary_link": (30.0, 1),
    "unclassified": (30.0, 0),
    "residential": (25.0, 0),
    "living_street": (15.0, 0),
    "service": (20.0, 0),
}

_NUM_RE = re.compile(r"(\d+(?:\.\d+)?)")


@dataclass
class RawCityGraph:
    node_lon: np.ndarray        # float32 [N]
    node_lat: np.ndarray        # float32 [N]
    fwd_offsets: np.ndarray     # uint32 [N + 1]
    fwd_to: np.ndarray          # uint32 [E]
    fwd_weight: np.ndarray      # float32 [E]
    fwd_length: np.ndarray      # float32 [E]
    fwd_road_class: np.ndarray  # uint8 [E]
    rev_offsets: np.ndarray     # uint32 [N + 1]
    rev_from: np.ndarray        # uint32 [E]
    rev_weight: np.ndarray      # float32 [E]
    max_speed_mps: float


def _parse_highway(val: Any) -> str:
    if isinstance(val, (list, tuple)):
        return str(val[0]) if val else "residential"
    return str(val) if val else "residential"


def _parse_speed_kph(maxspeed: Any, highway: str) -> tuple[float, int]:
    default_kph, road_class = SPEED_DEFAULTS_KPH.get(highway, (28.0, 0))
    if maxspeed is None:
        return default_kph, road_class

    if isinstance(maxspeed, (list, tuple)):
        vals = [v for v in maxspeed if v is not None]
        raw = str(vals[0]) if vals else ""
    else:
        raw = str(maxspeed)

    m = _NUM_RE.search(raw)
    if not m:
        return default_kph, road_class

    speed = float(m.group(1))
    if "mph" in raw.lower():
        speed *= 1.60934
    speed = max(10.0, min(120.0, speed))
    return speed, road_class


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6371000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = phi2 - phi1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dphi * 0.5) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dl * 0.5) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def fetch_city_graph(
    place: str | None = None,
    center: tuple[float, float] | None = None,
    dist_m: int = 11000,
    cache_path: Path | None = None,
) -> RawCityGraph:
    """Download (or load cached) drivable OSM road network and build clean CSR arrays."""
    ox.settings.use_cache = True
    if cache_path is not None:
        ox.settings.cache_folder = str(cache_path.parent / "osmnx_http_cache")

    if cache_path is not None and cache_path.exists():
        print(f"[osm] Loading cached GraphML from {cache_path}...")
        G = ox.load_graphml(cache_path)
    else:
        if place is not None:
            print(f"[osm] Downloading OSM drivable network for place='{place}'...")
            G = ox.graph_from_place(place, network_type="drive", simplify=True)
        elif center is not None:
            print(f"[osm] Downloading OSM drivable network around {center} (r={dist_m}m)...")
            G = ox.graph_from_point(center, dist=dist_m, network_type="drive", simplify=True)
        else:
            raise ValueError("Provide either place or center.")

        if cache_path is not None:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            ox.save_graphml(G, cache_path)
            print(f"[osm] Saved GraphML cache to {cache_path}")

    # Keep the largest strongly connected component so every click-pair is routable
    sccs = list(nx.strongly_connected_components(G))
    largest_scc = max(sccs, key=len)
    G = G.subgraph(largest_scc).copy()
    print(f"[osm] Largest SCC: {G.number_of_nodes():,} nodes, {G.number_of_edges():,} multi-edges")

    # Compact contiguous node IDs
    osm_nodes = list(G.nodes())
    node_to_idx = {osm_id: idx for idx, osm_id in enumerate(osm_nodes)}
    n = len(osm_nodes)

    node_lon = np.empty(n, dtype=np.float32)
    node_lat = np.empty(n, dtype=np.float32)
    for idx, osm_id in enumerate(osm_nodes):
        data = G.nodes[osm_id]
        node_lon[idx] = float(data["x"])
        node_lat[idx] = float(data["y"])

    # Collapse parallel edges to minimum travel-time edge, skip self-loops
    best_edges: dict[tuple[int, int], tuple[float, float, int]] = {}
    for u_osm, v_osm, data in G.edges(data=True):
        u = node_to_idx[u_osm]
        v = node_to_idx[v_osm]
        if u == v:
            continue
        length_m = float(data.get("length", 1.0))
        if length_m < 0.5:
            length_m = 0.5
        hw = _parse_highway(data.get("highway"))
        speed_kph, road_class = _parse_speed_kph(data.get("maxspeed"), hw)
        # Apply a mild urban congestion/intersection realism factor (0.85x posted speed)
        effective_mps = (speed_kph / 3.6) * 0.85
        travel_s = max(0.05, length_m / effective_mps)

        key = (u, v)
        prev = best_edges.get(key)
        if prev is None or travel_s < prev[0]:
            best_edges[key] = (travel_s, length_m, road_class)

    e = len(best_edges)
    print(f"[osm] Deduplicated directed edges: {e:,}")

    # Build forward CSR
    fwd_lists: list[list[tuple[int, float, float, int]]] = [[] for _ in range(n)]
    rev_lists: list[list[tuple[int, float]]] = [[] for _ in range(n)]

    max_effective_speed = 1.0
    for (u, v), (w, length_m, rc) in best_edges.items():
        fwd_lists[u].append((v, w, length_m, rc))
        rev_lists[v].append((u, w))
        straight_m = haversine_m(
            float(node_lon[u]), float(node_lat[u]), float(node_lon[v]), float(node_lat[v])
        )
        eff = straight_m / w
        if eff > max_effective_speed:
            max_effective_speed = eff

    # Small safety margin guarantees A* haversine heuristic is 100% admissible
    max_speed_mps = float(max_effective_speed * 1.005)

    fwd_offsets = np.zeros(n + 1, dtype=np.uint32)
    fwd_to = np.empty(e, dtype=np.uint32)
    fwd_weight = np.empty(e, dtype=np.float32)
    fwd_length = np.empty(e, dtype=np.float32)
    fwd_road_class = np.empty(e, dtype=np.uint8)

    cursor = 0
    for u in range(n):
        fwd_offsets[u] = cursor
        adj = fwd_lists[u]
        adj.sort(key=lambda item: item[0])
        for v, w, length_m, rc in adj:
            fwd_to[cursor] = v
            fwd_weight[cursor] = w
            fwd_length[cursor] = length_m
            fwd_road_class[cursor] = rc
            cursor += 1
    fwd_offsets[n] = cursor

    rev_offsets = np.zeros(n + 1, dtype=np.uint32)
    rev_from = np.empty(e, dtype=np.uint32)
    rev_weight = np.empty(e, dtype=np.float32)

    cursor = 0
    for v in range(n):
        rev_offsets[v] = cursor
        adj = rev_lists[v]
        adj.sort(key=lambda item: item[0])
        for u, w in adj:
            rev_from[cursor] = u
            rev_weight[cursor] = w
            cursor += 1
    rev_offsets[n] = cursor

    return RawCityGraph(
        node_lon=node_lon,
        node_lat=node_lat,
        fwd_offsets=fwd_offsets,
        fwd_to=fwd_to,
        fwd_weight=fwd_weight,
        fwd_length=fwd_length,
        fwd_road_class=fwd_road_class,
        rev_offsets=rev_offsets,
        rev_from=rev_from,
        rev_weight=rev_weight,
        max_speed_mps=max_speed_mps,
    )


def snap_to_node(node_lon: np.ndarray, node_lat: np.ndarray, lon: float, lat: float) -> int:
    """Return index of nearest graph node to (lon, lat)."""
    cos_lat = math.cos(math.radians(lat))
    dlon = (node_lon - lon) * cos_lat
    dlat = node_lat - lat
    d2 = dlon * dlon + dlat * dlat
    return int(np.argmin(d2))
