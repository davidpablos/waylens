"""CLI to build compiled Waylens city packs (.wlgraph.gz + .meta.json) and update data/cities.json."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from .alt import compute_alt_landmarks, dijkstra_all
from .ch import build_contraction_hierarchy, ch_query_dist
from .cities import CITY_CONFIGS
from .format import WaylensGraph, write_graph
from .osm import fetch_city_graph, snap_to_node


def generate_default_presets(graph: WaylensGraph, city_name: str) -> list[dict]:
    """Generate 3 well-spaced routes automatically for custom cities without curated presets."""
    min_lon, max_lon = float(np.min(graph.node_lon)), float(np.max(graph.node_lon))
    min_lat, max_lat = float(np.min(graph.node_lat)), float(np.max(graph.node_lat))
    cx = 0.5 * (min_lon + max_lon)
    cy = 0.5 * (min_lat + max_lat)
    dx = (max_lon - min_lon) * 0.32
    dy = (max_lat - min_lat) * 0.32

    specs = [
        ("center-north", f"Centro → Norte ({city_name})", "Ruta urbana desde el centro hacia el norte", [cx, cy - dy * 0.25], [cx + dx * 0.15, cy + dy]),
        ("west-east", f"Oeste → Este ({city_name})", "Cruce completo horizontal de la ciudad", [cx - dx, cy], [cx + dx, cy]),
        ("south-north", f"Sur → Norte ({city_name})", "Cruce completo vertical de la ciudad", [cx - dx * 0.2, cy - dy], [cx + dx * 0.2, cy + dy]),
    ]
    out = []
    for pid, name, subtitle, p_from, p_to in specs:
        fn = snap_to_node(graph.node_lon, graph.node_lat, p_from[0], p_from[1])
        tn = snap_to_node(graph.node_lon, graph.node_lat, p_to[0], p_to[1])
        out.append(
            {
                "id": pid,
                "name": name,
                "subtitle": subtitle,
                "fromNode": fn,
                "toNode": tn,
                "from": [float(graph.node_lon[fn]), float(graph.node_lat[fn])],
                "to": [float(graph.node_lon[tn]), float(graph.node_lat[tn])],
            }
        )
    return out


def update_city_manifest(out_dir: Path, city_entry: dict) -> Path:
    """Create or update data/cities.json so the web UI discovers the new city automatically."""
    manifest_path = out_dir / "cities.json"
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        manifest = {"defaultCity": city_entry["id"], "cities": []}

    cities = [c for c in manifest.get("cities", []) if c["id"] != city_entry["id"]]
    cities.append(city_entry)
    # Keep default city first, then alphabetical
    default_id = manifest.get("defaultCity", city_entry["id"])
    cities.sort(key=lambda c: (0 if c["id"] == default_id else 1, c["name"].lower()))
    manifest["defaultCity"] = default_id
    manifest["cities"] = cities

    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest_path


def verify_graph(g: WaylensGraph, samples: int = 40, seed: int = 42) -> dict:
    rng = np.random.default_rng(seed)
    n = g.num_nodes
    max_abs_err = 0.0
    ch_settled_list: list[int] = []
    dijk_approx_list: list[int] = []

    for _ in range(samples):
        s = int(rng.integers(0, n))
        t = int(rng.integers(0, n))
        d_all = dijkstra_all(g.fwd_offsets, g.fwd_to, g.fwd_weight, s)
        d_ref = float(d_all[t])
        d_ch, ch_settled = ch_query_dist(
            g.ch_fwd_offsets,
            g.ch_fwd_to,
            g.ch_fwd_weight,
            g.ch_bwd_offsets,
            g.ch_bwd_to,
            g.ch_bwd_weight,
            s,
            t,
        )
        err = abs(d_ref - d_ch)
        if err > max_abs_err:
            max_abs_err = err
        if err > 1e-2:
            raise AssertionError(f"CH mismatch on ({s}->{t}): ref={d_ref:.4f}, ch={d_ch:.4f}")
        ch_settled_list.append(ch_settled)
        dijk_approx_list.append(int(np.sum(d_all <= d_ref)))

    avg_ch = float(np.mean(ch_settled_list))
    avg_dijk = float(np.mean(dijk_approx_list))
    speedup = avg_dijk / max(1.0, avg_ch)
    print(
        f"[verify] {samples} random routes PASSED | max_err={max_abs_err:.6f}s | "
        f"avg settled: Dijkstra={avg_dijk:,.0f} vs CH={avg_ch:,.0f} ({speedup:.1f}x fewer nodes!)"
    )
    return {
        "verified_samples": samples,
        "max_abs_error_s": round(max_abs_err, 6),
        "avg_dijkstra_settled": round(avg_dijk, 1),
        "avg_ch_settled": round(avg_ch, 1),
        "avg_ch_node_speedup": round(speedup, 1),
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build a Waylens binary city pack from OpenStreetMap (preset or custom coordinates)."
    )
    parser.add_argument(
        "--city",
        choices=list(CITY_CONFIGS.keys()),
        help="Built-in city preset from cities.py (e.g. madrid, barcelona, paris, manhattan).",
    )
    parser.add_argument("--custom-id", help="Slug ID for a custom city (e.g. sevilla, bilbao, tokyo).")
    parser.add_argument("--name", help="Display name for a custom city (e.g. 'Sevilla').")
    parser.add_argument("--country", default="", help="Country label for a custom city.")
    parser.add_argument("--lat", type=float, help="Center latitude for a custom city.")
    parser.add_argument("--lon", type=float, help="Center longitude for a custom city.")
    parser.add_argument("--dist-m", type=int, default=None, help="Radius in meters around center.")
    parser.add_argument("--landmarks", type=int, default=12, help="Number of ALT perimeter landmarks.")
    parser.add_argument("--out-dir", type=Path, default=Path("../data"))
    parser.add_argument("--cache-dir", type=Path, default=Path("cache"))
    parser.add_argument("--verify-samples", type=int, default=40)
    args = parser.parse_args()

    if args.custom_id:
        if args.lat is None or args.lon is None:
            parser.error("--custom-id requires --lat and --lon")
        city_id = args.custom_id.strip().lower()
        city_name = args.name or city_id.capitalize()
        country = args.country or "Custom"
        center = (args.lat, args.lon)
        dist_m = args.dist_m or 8000
        initial_view = {"lon": args.lon, "lat": args.lat, "zoom": 12.4, "pitch": 0, "bearing": 0}
        curated_presets = None
    else:
        city_id = args.city or "madrid"
        cfg = CITY_CONFIGS[city_id]
        city_name = cfg["name"]
        country = cfg["country"]
        center = cfg["center"]
        dist_m = args.dist_m or cfg["dist_m"]
        initial_view = cfg["initial_view"]
        curated_presets = cfg["presets"]

    cache_file = args.cache_dir / f"{city_id}.graphml"

    raw = fetch_city_graph(
        center=center,
        dist_m=dist_m,
        cache_path=cache_file,
    )

    lm_nodes, dist_from, dist_to = compute_alt_landmarks(
        raw.fwd_offsets,
        raw.fwd_to,
        raw.fwd_weight,
        raw.rev_offsets,
        raw.rev_from,
        raw.rev_weight,
        num_landmarks=args.landmarks,
    )

    ch = build_contraction_hierarchy(
        raw.fwd_offsets,
        raw.fwd_to,
        raw.fwd_weight,
    )

    graph = WaylensGraph(
        node_lon=raw.node_lon,
        node_lat=raw.node_lat,
        fwd_offsets=raw.fwd_offsets,
        fwd_to=raw.fwd_to,
        fwd_weight=raw.fwd_weight,
        fwd_length=raw.fwd_length,
        fwd_road_class=raw.fwd_road_class,
        rev_offsets=raw.rev_offsets,
        rev_from=raw.rev_from,
        rev_weight=raw.rev_weight,
        landmark_nodes=lm_nodes,
        dist_from_landmark=dist_from,
        dist_to_landmark=dist_to,
        node_rank=ch.node_rank,
        ch_fwd_offsets=ch.ch_fwd_offsets,
        ch_fwd_to=ch.ch_fwd_to,
        ch_fwd_weight=ch.ch_fwd_weight,
        ch_fwd_mid=ch.ch_fwd_mid,
        ch_bwd_offsets=ch.ch_bwd_offsets,
        ch_bwd_to=ch.ch_bwd_to,
        ch_bwd_weight=ch.ch_bwd_weight,
        ch_bwd_mid=ch.ch_bwd_mid,
        max_speed_mps=raw.max_speed_mps,
    )

    verify_stats = verify_graph(graph, samples=args.verify_samples)

    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    bin_path = out_dir / f"{city_id}.wlgraph.gz"
    raw_bytes, gz_bytes = write_graph(graph, bin_path, compress=True)
    print(f"[out] Wrote {bin_path} ({gz_bytes / 1e6:.2f} MB gzipped, {raw_bytes / 1e6:.2f} MB raw)")

    if curated_presets is not None:
        presets = []
        for p in curated_presets:
            from_node = snap_to_node(graph.node_lon, graph.node_lat, p["from"][0], p["from"][1])
            to_node = snap_to_node(graph.node_lon, graph.node_lat, p["to"][0], p["to"][1])
            presets.append(
                {
                    "id": p["id"],
                    "name": p["name"],
                    "subtitle": p["subtitle"],
                    "fromNode": from_node,
                    "toNode": to_node,
                    "from": [float(graph.node_lon[from_node]), float(graph.node_lat[from_node])],
                    "to": [float(graph.node_lon[to_node]), float(graph.node_lat[to_node])],
                }
            )
    else:
        presets = generate_default_presets(graph, city_name)

    meta = {
        "id": city_id,
        "name": city_name,
        "country": country,
        "graphUrl": f"/data/{city_id}.wlgraph.gz",
        "initialView": initial_view,
        "bbox": [
            float(np.min(graph.node_lon)),
            float(np.min(graph.node_lat)),
            float(np.max(graph.node_lon)),
            float(np.max(graph.node_lat)),
        ],
        "stats": {
            "nodes": graph.num_nodes,
            "edges": graph.num_edges,
            "chFwdEdges": graph.num_ch_fwd_edges,
            "chBwdEdges": graph.num_ch_bwd_edges,
            "shortcuts": ch.shortcuts_added,
            "landmarks": graph.num_landmarks,
            "maxSpeedKph": round(graph.max_speed_mps * 3.6, 1),
            "rawBytes": raw_bytes,
            "gzipBytes": gz_bytes,
            **verify_stats,
        },
        "presets": presets,
    }

    meta_path = out_dir / f"{city_id}.meta.json"
    meta_path.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[out] Wrote {meta_path}")

    manifest_path = update_city_manifest(
        out_dir,
        {
            "id": city_id,
            "name": city_name,
            "country": country,
            "metaUrl": f"/data/{city_id}.meta.json",
            "nodes": graph.num_nodes,
            "edges": graph.num_edges,
            "gzipBytes": gz_bytes,
        },
    )
    print(f"[out] Updated manifest {manifest_path}")


if __name__ == "__main__":
    main()
