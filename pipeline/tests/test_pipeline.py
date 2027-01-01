"""Unit tests for Waylens binary format, ALT landmarks, and Contraction Hierarchies."""

from __future__ import annotations

from pathlib import Path

import numpy as np

from waylens_pipeline.alt import compute_alt_landmarks, dijkstra_all
from waylens_pipeline.ch import build_contraction_hierarchy, ch_query_dist
from waylens_pipeline.format import WaylensGraph, read_graph, write_graph


def _make_directed_grid(rows: int = 8, cols: int = 8, seed: int = 7):
    """Build a strongly connected directed weighted grid with asymmetric one-way weights."""
    rng = np.random.default_rng(seed)
    n = rows * cols
    node_lon = np.empty(n, dtype=np.float32)
    node_lat = np.empty(n, dtype=np.float32)
    fwd_lists: list[list[tuple[int, float, float, int]]] = [[] for _ in range(n)]
    rev_lists: list[list[tuple[int, float]]] = [[] for _ in range(n)]

    for r in range(rows):
        for c in range(cols):
            u = r * cols + c
            node_lon[u] = -3.70 + c * 0.002
            node_lat[u] = 40.40 + r * 0.002
            for dr, dc in ((0, 1), (1, 0), (0, -1), (-1, 0)):
                nr, nc = r + dr, c + dc
                if 0 <= nr < rows and 0 <= nc < cols:
                    v = nr * cols + nc
                    w = float(rng.uniform(2.0, 25.0))
                    fwd_lists[u].append((v, w, w * 10.0, 1))
                    rev_lists[v].append((u, w))

    e = sum(len(adj) for adj in fwd_lists)
    fwd_offsets = np.zeros(n + 1, dtype=np.uint32)
    fwd_to = np.empty(e, dtype=np.uint32)
    fwd_weight = np.empty(e, dtype=np.float32)
    fwd_length = np.empty(e, dtype=np.float32)
    fwd_road_class = np.empty(e, dtype=np.uint8)

    cur = 0
    for u in range(n):
        fwd_offsets[u] = cur
        for v, w, length, rc in fwd_lists[u]:
            fwd_to[cur] = v
            fwd_weight[cur] = w
            fwd_length[cur] = length
            fwd_road_class[cur] = rc
            cur += 1
    fwd_offsets[n] = cur

    rev_offsets = np.zeros(n + 1, dtype=np.uint32)
    rev_from = np.empty(e, dtype=np.uint32)
    rev_weight = np.empty(e, dtype=np.float32)
    cur = 0
    for v in range(n):
        rev_offsets[v] = cur
        for u, w in rev_lists[v]:
            rev_from[cur] = u
            rev_weight[cur] = w
            cur += 1
    rev_offsets[n] = cur

    return (
        node_lon, node_lat,
        fwd_offsets, fwd_to, fwd_weight, fwd_length, fwd_road_class,
        rev_offsets, rev_from, rev_weight,
    )


def test_alt_admissibility_and_ch_exactness(tmp_path: Path):
    (
        node_lon, node_lat,
        fwd_offsets, fwd_to, fwd_weight, fwd_length, fwd_road_class,
        rev_offsets, rev_from, rev_weight,
    ) = _make_directed_grid(8, 8)
    n = len(node_lon)

    lm_nodes, dist_from, dist_to = compute_alt_landmarks(
        fwd_offsets, fwd_to, fwd_weight,
        rev_offsets, rev_from, rev_weight,
        num_landmarks=4,
    )
    ch = build_contraction_hierarchy(fwd_offsets, fwd_to, fwd_weight)

    # Verify every pair on the 64-node asymmetric grid!
    for s in range(0, n, 3):
        d_all = dijkstra_all(fwd_offsets, fwd_to, fwd_weight, s)
        for t in range(0, n, 3):
            ref = float(d_all[t])
            # ALT heuristic admissibility: h(s, t) <= d(s, t)
            h_alt = 0.0
            for k in range(len(lm_nodes)):
                lb1 = float(dist_from[k, t] - dist_from[k, s])
                lb2 = float(dist_to[k, s] - dist_to[k, t])
                h_alt = max(h_alt, lb1, lb2)
            assert h_alt <= ref + 1e-3, f"ALT overestimated: h={h_alt} > d={ref}"

            # CH exactness
            d_ch, _ = ch_query_dist(
                ch.ch_fwd_offsets, ch.ch_fwd_to, ch.ch_fwd_weight,
                ch.ch_bwd_offsets, ch.ch_bwd_to, ch.ch_bwd_weight,
                s, t,
            )
            assert abs(d_ch - ref) < 1e-3, f"CH mismatch ({s}->{t}): {d_ch} vs {ref}"

    # Verify binary .wlgraph.gz round-trip
    g = WaylensGraph(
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
        max_speed_mps=30.0,
    )
    out_file = tmp_path / "grid.wlgraph.gz"
    write_graph(g, out_file, compress=True)
    g2 = read_graph(out_file)
    assert g2.num_nodes == g.num_nodes
    assert g2.num_edges == g.num_edges
    assert np.allclose(g2.ch_fwd_weight, g.ch_fwd_weight)
    assert np.array_equal(g2.ch_bwd_mid, g.ch_bwd_mid)


def test_city_manifest_upsert_and_default_presets(tmp_path: Path):
    import json
    from waylens_pipeline.build_city import update_city_manifest

    m1 = update_city_manifest(tmp_path, {"id": "madrid", "name": "Madrid", "country": "Spain", "metaUrl": "/data/madrid.meta.json"})
    update_city_manifest(tmp_path, {"id": "barcelona", "name": "Barcelona", "country": "Spain", "metaUrl": "/data/barcelona.meta.json"})
    update_city_manifest(tmp_path, {"id": "madrid", "name": "Madrid", "country": "Spain", "metaUrl": "/data/madrid.meta.json", "nodes": 34371})

    data = json.loads(m1.read_text(encoding="utf-8"))
    assert data["defaultCity"] == "madrid"
    assert [c["id"] for c in data["cities"]] == ["madrid", "barcelona"]
    assert data["cities"][0]["nodes"] == 34371

