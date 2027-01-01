"""CLI to build compiled Waylens city packs (.wlgraph.gz + .meta.json)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from .alt import compute_alt_landmarks, dijkstra_all
from .ch import build_contraction_hierarchy, ch_query_dist
from .format import WaylensGraph, write_graph
from .osm import fetch_city_graph, snap_to_node

CITY_CONFIGS = {
    "madrid": {
        "name": "Madrid",
        "country": "Spain",
        "center": (40.4230, -3.6920),
        "dist_m": 10500,
        "initial_view": {"lon": -3.6920, "lat": 40.4230, "zoom": 12.1, "pitch": 36, "bearing": -8},
        "presets": [
            {
                "id": "barajas-casa-campo",
                "name": "Aeropuerto Barajas → Casa de Campo",
                "subtitle": "Cruce completo Este–Oeste por M-30/A-2 (CH brilla)",
                "from": [-3.5915, 40.4675],
                "to": [-3.7605, 40.4150],
            },
            {
                "id": "sol-bernabeu",
                "name": "Puerta del Sol → Santiago Bernabéu",
                "subtitle": "Eje clásico Norte por el Paseo de la Castellana",
                "from": [-3.7035, 40.4169],
                "to": [-3.6883, 40.4530],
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
    }
}


def verify_graph(g: WaylensGraph, samples: int = 50, seed: int = 42) -> dict:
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
    parser = argparse.ArgumentParser(description="Build a Waylens binary city pack.")
    parser.add_argument("--city", default="madrid", choices=list(CITY_CONFIGS.keys()))
    parser.add_argument("--landmarks", type=int, default=12)
    parser.add_argument("--out-dir", type=Path, default=Path("../data"))
    parser.add_argument("--cache-dir", type=Path, default=Path("cache"))
    parser.add_argument("--verify-samples", type=int, default=40)
    args = parser.parse_args()

    cfg = CITY_CONFIGS[args.city]
    cache_file = args.cache_dir / f"{args.city}.graphml"

    raw = fetch_city_graph(
        center=cfg["center"],
        dist_m=cfg["dist_m"],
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
    bin_path = out_dir / f"{args.city}.wlgraph.gz"
    raw_bytes, gz_bytes = write_graph(graph, bin_path, compress=True)
    print(
        f"[out] Wrote {bin_path} ({gz_bytes / 1e6:.2f} MB gzipped, {raw_bytes / 1e6:.2f} MB raw)"
    )

    # Snap curated presets to real graph nodes
    presets = []
    for p in cfg["presets"]:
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

    meta = {
        "id": args.city,
        "name": cfg["name"],
        "country": cfg["country"],
        "graphUrl": f"/data/{args.city}.wlgraph.gz",
        "initialView": cfg["initial_view"],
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

    meta_path = out_dir / f"{args.city}.meta.json"
    meta_path.write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[out] Wrote {meta_path}")


if __name__ == "__main__":
    main()
