"""Contraction Hierarchies (CH) builder and exact verifier accelerated with Numba."""

from __future__ import annotations

import time
from dataclasses import dataclass

import numpy as np
from numba import njit


@dataclass
class CHResult:
    node_rank: np.ndarray      # uint32 [N]
    ch_fwd_offsets: np.ndarray  # uint32 [N + 1]
    ch_fwd_to: np.ndarray       # uint32 [Ef]
    ch_fwd_weight: np.ndarray   # float32 [Ef]
    ch_fwd_mid: np.ndarray      # int32 [Ef]
    ch_bwd_offsets: np.ndarray  # uint32 [N + 1]
    ch_bwd_to: np.ndarray       # uint32 [Eb]
    ch_bwd_weight: np.ndarray   # float32 [Eb]
    ch_bwd_mid: np.ndarray      # int32 [Eb]
    shortcuts_added: int


@njit(cache=True)
def _pq_push(keys: np.ndarray, vals: np.ndarray, size: int, key: float, val: int) -> int:
    i = size
    keys[i] = key
    vals[i] = val
    size += 1
    while i > 0:
        p = (i - 1) >> 1
        if keys[p] <= keys[i]:
            break
        keys[i], keys[p] = keys[p], keys[i]
        vals[i], vals[p] = vals[p], vals[i]
        i = p
    return size


@njit(cache=True)
def _pq_pop(keys: np.ndarray, vals: np.ndarray, size: int) -> tuple[float, int, int]:
    k = keys[0]
    v = vals[0]
    size -= 1
    if size > 0:
        keys[0] = keys[size]
        vals[0] = vals[size]
        i = 0
        while True:
            l = (i << 1) + 1
            r = l + 1
            s = i
            if l < size and keys[l] < keys[s]:
                s = l
            if r < size and keys[r] < keys[s]:
                s = r
            if s == i:
                break
            keys[i], keys[s] = keys[s], keys[i]
            vals[i], vals[s] = vals[s], vals[i]
            i = s
    return k, v, size


@njit(cache=True)
def _witness_search(
    src: int,
    skip_node: int,
    max_dist: float,
    max_settled: int,
    out_head: np.ndarray,
    out_to: np.ndarray,
    out_w: np.ndarray,
    out_next: np.ndarray,
    contracted: np.ndarray,
    dist: np.ndarray,
    stamp: np.ndarray,
    cur_stamp: int,
    ws_keys: np.ndarray,
    ws_vals: np.ndarray,
) -> None:
    """Bounded local Dijkstra avoiding skip_node and all contracted nodes."""
    dist[src] = 0.0
    stamp[src] = cur_stamp
    hsize = 0
    hsize = _pq_push(ws_keys, ws_vals, hsize, 0.0, src)
    settled = 0
    cap = ws_keys.shape[0]

    while hsize > 0 and settled < max_settled:
        d, u, hsize = _pq_pop(ws_keys, ws_vals, hsize)
        if d > max_dist:
            break
        if stamp[u] == cur_stamp and d > dist[u]:
            continue
        settled += 1
        eidx = out_head[u]
        while eidx != -1:
            v = out_to[eidx]
            if v != skip_node and contracted[v] == 0:
                nd = d + out_w[eidx]
                if nd <= max_dist:
                    if stamp[v] != cur_stamp or nd < dist[v]:
                        dist[v] = nd
                        stamp[v] = cur_stamp
                        if hsize < cap:
                            hsize = _pq_push(ws_keys, ws_vals, hsize, nd, v)
            eidx = out_next[eidx]


@njit(cache=True)
def _gather_active_in(
    w: int,
    in_head: np.ndarray,
    in_from: np.ndarray,
    in_w: np.ndarray,
    in_next: np.ndarray,
    contracted: np.ndarray,
    buf_u: np.ndarray,
    buf_w: np.ndarray,
) -> int:
    count = 0
    cap = buf_u.shape[0]
    eidx = in_head[w]
    while eidx != -1:
        u = in_from[eidx]
        if contracted[u] == 0 and u != w:
            wt = in_w[eidx]
            found = -1
            for i in range(count):
                if buf_u[i] == u:
                    found = i
                    break
            if found >= 0:
                if wt < buf_w[found]:
                    buf_w[found] = wt
            elif count < cap:
                buf_u[count] = u
                buf_w[count] = wt
                count += 1
        eidx = in_next[eidx]
    return count


@njit(cache=True)
def _gather_active_out(
    w: int,
    out_head: np.ndarray,
    out_to: np.ndarray,
    out_w: np.ndarray,
    out_next: np.ndarray,
    contracted: np.ndarray,
    buf_v: np.ndarray,
    buf_w: np.ndarray,
) -> int:
    count = 0
    cap = buf_v.shape[0]
    eidx = out_head[w]
    while eidx != -1:
        v = out_to[eidx]
        if contracted[v] == 0 and v != w:
            wt = out_w[eidx]
            found = -1
            for i in range(count):
                if buf_v[i] == v:
                    found = i
                    break
            if found >= 0:
                if wt < buf_w[found]:
                    buf_w[found] = wt
            elif count < cap:
                buf_v[count] = v
                buf_w[count] = wt
                count += 1
        eidx = out_next[eidx]
    return count


@njit(cache=True)
def _compute_priority(
    w: int,
    out_head: np.ndarray,
    out_to: np.ndarray,
    out_w: np.ndarray,
    out_next: np.ndarray,
    in_head: np.ndarray,
    in_from: np.ndarray,
    in_w: np.ndarray,
    in_next: np.ndarray,
    contracted: np.ndarray,
    contracted_neighbors: np.ndarray,
    node_level: np.ndarray,
    dist: np.ndarray,
    stamp: np.ndarray,
    cur_stamp: int,
    ws_keys: np.ndarray,
    ws_vals: np.ndarray,
    in_u: np.ndarray,
    in_wt: np.ndarray,
    out_v: np.ndarray,
    out_wt: np.ndarray,
    max_settled: int,
) -> tuple[float, int]:
    ni = _gather_active_in(w, in_head, in_from, in_w, in_next, contracted, in_u, in_wt)
    no = _gather_active_out(w, out_head, out_to, out_w, out_next, contracted, out_v, out_wt)

    shortcuts = 0
    if ni > 0 and no > 0:
        max_w2 = 0.0
        for j in range(no):
            if out_wt[j] > max_w2:
                max_w2 = out_wt[j]
        for i in range(ni):
            u = in_u[i]
            w1 = in_wt[i]
            cur_stamp += 1
            _witness_search(
                u,
                w,
                w1 + max_w2,
                max_settled,
                out_head,
                out_to,
                out_w,
                out_next,
                contracted,
                dist,
                stamp,
                cur_stamp,
                ws_keys,
                ws_vals,
            )
            for j in range(no):
                v = out_v[j]
                if u == v:
                    continue
                cand = w1 + out_wt[j]
                if stamp[v] != cur_stamp or dist[v] > cand:
                    shortcuts += 1

    edge_diff = shortcuts - (ni + no)
    prio = float(2 * edge_diff + contracted_neighbors[w] + node_level[w])
    return prio, cur_stamp


@njit(cache=True)
def _build_ch_numba(
    fwd_offsets: np.ndarray,
    fwd_to: np.ndarray,
    fwd_weight: np.ndarray,
    max_settled_sim: int,
    max_settled_real: int,
):
    n = fwd_offsets.shape[0] - 1
    e = fwd_to.shape[0]

    # Allocate edge pools (grow dynamically if needed, starting at 6x original edges)
    pool_cap = max(1024, e * 8)
    out_head = np.full(n, -1, dtype=np.int32)
    out_to = np.empty(pool_cap, dtype=np.int32)
    out_w = np.empty(pool_cap, dtype=np.float32)
    out_mid = np.empty(pool_cap, dtype=np.int32)
    out_next = np.empty(pool_cap, dtype=np.int32)

    in_head = np.full(n, -1, dtype=np.int32)
    in_from = np.empty(pool_cap, dtype=np.int32)
    in_w = np.empty(pool_cap, dtype=np.float32)
    in_next = np.empty(pool_cap, dtype=np.int32)

    edge_count = 0
    for u in range(n):
        for idx in range(fwd_offsets[u], fwd_offsets[u + 1]):
            v = int(fwd_to[idx])
            wt = np.float32(fwd_weight[idx])
            out_to[edge_count] = v
            out_w[edge_count] = wt
            out_mid[edge_count] = -1
            out_next[edge_count] = out_head[u]
            out_head[u] = edge_count

            in_from[edge_count] = u
            in_w[edge_count] = wt
            in_next[edge_count] = in_head[v]
            in_head[v] = edge_count
            edge_count += 1

    contracted = np.zeros(n, dtype=np.uint8)
    node_rank = np.zeros(n, dtype=np.uint32)
    contracted_neighbors = np.zeros(n, dtype=np.int32)
    node_level = np.zeros(n, dtype=np.int32)

    dist = np.empty(n, dtype=np.float32)
    stamp = np.zeros(n, dtype=np.int32)
    cur_stamp = 0

    ws_keys = np.empty(8192, dtype=np.float32)
    ws_vals = np.empty(8192, dtype=np.int32)

    in_u = np.empty(2048, dtype=np.int32)
    in_wt = np.empty(2048, dtype=np.float32)
    out_v = np.empty(2048, dtype=np.int32)
    out_wt = np.empty(2048, dtype=np.float32)

    # Priority queue for contraction order
    pq_cap = max(1024, n * 16)
    pq_keys = np.empty(pq_cap, dtype=np.float32)
    pq_vals = np.empty(pq_cap, dtype=np.int32)
    pq_size = 0

    for w in range(n):
        prio, cur_stamp = _compute_priority(
            w,
            out_head, out_to, out_w, out_next,
            in_head, in_from, in_w, in_next,
            contracted, contracted_neighbors, node_level,
            dist, stamp, cur_stamp,
            ws_keys, ws_vals,
            in_u, in_wt, out_v, out_wt,
            max_settled_sim,
        )
        pq_size = _pq_push(pq_keys, pq_vals, pq_size, np.float32(prio), w)

    rank_counter = 0
    shortcuts_added = 0
    lazy_repush_count = 0

    while pq_size > 0:
        old_prio, w, pq_size = _pq_pop(pq_keys, pq_vals, pq_size)
        if contracted[w] != 0:
            continue

        # Lazy priority refresh
        if pq_size > 0:
            new_prio, cur_stamp = _compute_priority(
                w,
                out_head, out_to, out_w, out_next,
                in_head, in_from, in_w, in_next,
                contracted, contracted_neighbors, node_level,
                dist, stamp, cur_stamp,
                ws_keys, ws_vals,
                in_u, in_wt, out_v, out_wt,
                max_settled_sim,
            )
            if new_prio > pq_keys[0] and lazy_repush_count < 64:
                if pq_size >= pq_cap:
                    new_cap = pq_cap * 2
                    nk = np.empty(new_cap, dtype=np.float32)
                    nv = np.empty(new_cap, dtype=np.int32)
                    nk[:pq_cap] = pq_keys
                    nv[:pq_cap] = pq_vals
                    pq_keys = nk
                    pq_vals = nv
                    pq_cap = new_cap
                pq_size = _pq_push(pq_keys, pq_vals, pq_size, np.float32(new_prio), w)
                lazy_repush_count += 1
                continue

        lazy_repush_count = 0

        # Contract node w
        ni = _gather_active_in(w, in_head, in_from, in_w, in_next, contracted, in_u, in_wt)
        no = _gather_active_out(w, out_head, out_to, out_w, out_next, contracted, out_v, out_wt)

        if ni > 0 and no > 0:
            max_w2 = 0.0
            for j in range(no):
                if out_wt[j] > max_w2:
                    max_w2 = out_wt[j]

            for i in range(ni):
                u = in_u[i]
                w1 = in_wt[i]
                cur_stamp += 1
                _witness_search(
                    u,
                    w,
                    w1 + max_w2,
                    max_settled_real,
                    out_head,
                    out_to,
                    out_w,
                    out_next,
                    contracted,
                    dist,
                    stamp,
                    cur_stamp,
                    ws_keys,
                    ws_vals,
                )
                for j in range(no):
                    v = out_v[j]
                    if u == v:
                        continue
                    cand = np.float32(w1 + out_wt[j])
                    if stamp[v] != cur_stamp or dist[v] > cand:
                        # Check if (u -> v) already exists in out_head[u]
                        existing_idx = -1
                        eidx = out_head[u]
                        while eidx != -1:
                            if out_to[eidx] == v:
                                existing_idx = eidx
                                break
                            eidx = out_next[eidx]

                        if existing_idx != -1:
                            if cand < out_w[existing_idx]:
                                out_w[existing_idx] = cand
                                out_mid[existing_idx] = w
                                # Sync matching incoming edge weight
                                in_w[existing_idx] = cand
                        else:
                            if edge_count >= pool_cap:
                                new_cap = pool_cap * 2
                                n_out_to = np.empty(new_cap, dtype=np.int32)
                                n_out_w = np.empty(new_cap, dtype=np.float32)
                                n_out_mid = np.empty(new_cap, dtype=np.int32)
                                n_out_next = np.empty(new_cap, dtype=np.int32)
                                n_in_from = np.empty(new_cap, dtype=np.int32)
                                n_in_w = np.empty(new_cap, dtype=np.float32)
                                n_in_next = np.empty(new_cap, dtype=np.int32)

                                n_out_to[:pool_cap] = out_to
                                n_out_w[:pool_cap] = out_w
                                n_out_mid[:pool_cap] = out_mid
                                n_out_next[:pool_cap] = out_next
                                n_in_from[:pool_cap] = in_from
                                n_in_w[:pool_cap] = in_w
                                n_in_next[:pool_cap] = in_next

                                out_to = n_out_to
                                out_w = n_out_w
                                out_mid = n_out_mid
                                out_next = n_out_next
                                in_from = n_in_from
                                in_w = n_in_w
                                in_next = n_in_next
                                pool_cap = new_cap

                            out_to[edge_count] = v
                            out_w[edge_count] = cand
                            out_mid[edge_count] = w
                            out_next[edge_count] = out_head[u]
                            out_head[u] = edge_count

                            in_from[edge_count] = u
                            in_w[edge_count] = cand
                            in_next[edge_count] = in_head[v]
                            in_head[v] = edge_count

                            edge_count += 1
                            shortcuts_added += 1

        contracted[w] = 1
        node_rank[w] = rank_counter
        rank_counter += 1

        next_lvl = node_level[w] + 1
        for i in range(ni):
            u = in_u[i]
            contracted_neighbors[u] += 1
            if next_lvl > node_level[u]:
                node_level[u] = next_lvl
        for j in range(no):
            v = out_v[j]
            contracted_neighbors[v] += 1
            if next_lvl > node_level[v]:
                node_level[v] = next_lvl

    # Split edges into upward forward CSR (rank[v] > rank[u]) and upward backward CSR (rank[u] > rank[v])
    fwd_deg = np.zeros(n, dtype=np.uint32)
    bwd_deg = np.zeros(n, dtype=np.uint32)
    for u in range(n):
        ru = node_rank[u]
        eidx = out_head[u]
        while eidx != -1:
            v = out_to[eidx]
            rv = node_rank[v]
            if rv > ru:
                fwd_deg[u] += 1
            elif ru > rv:
                bwd_deg[v] += 1
            eidx = out_next[eidx]

    ch_fwd_offsets = np.zeros(n + 1, dtype=np.uint32)
    ch_bwd_offsets = np.zeros(n + 1, dtype=np.uint32)
    for i in range(n):
        ch_fwd_offsets[i + 1] = ch_fwd_offsets[i] + fwd_deg[i]
        ch_bwd_offsets[i + 1] = ch_bwd_offsets[i] + bwd_deg[i]

    ef = int(ch_fwd_offsets[n])
    eb = int(ch_bwd_offsets[n])

    ch_fwd_to = np.empty(ef, dtype=np.uint32)
    ch_fwd_weight = np.empty(ef, dtype=np.float32)
    ch_fwd_mid = np.empty(ef, dtype=np.int32)

    ch_bwd_to = np.empty(eb, dtype=np.uint32)
    ch_bwd_weight = np.empty(eb, dtype=np.float32)
    ch_bwd_mid = np.empty(eb, dtype=np.int32)

    fwd_cur = ch_fwd_offsets[:-1].copy()
    bwd_cur = ch_bwd_offsets[:-1].copy()

    for u in range(n):
        ru = node_rank[u]
        eidx = out_head[u]
        while eidx != -1:
            v = out_to[eidx]
            rv = node_rank[v]
            wt = out_w[eidx]
            mid = out_mid[eidx]
            if rv > ru:
                pos = fwd_cur[u]
                ch_fwd_to[pos] = v
                ch_fwd_weight[pos] = wt
                ch_fwd_mid[pos] = mid
                fwd_cur[u] = pos + 1
            elif ru > rv:
                pos = bwd_cur[v]
                ch_bwd_to[pos] = u
                ch_bwd_weight[pos] = wt
                ch_bwd_mid[pos] = mid
                bwd_cur[v] = pos + 1
            eidx = out_next[eidx]

    return (
        node_rank,
        ch_fwd_offsets,
        ch_fwd_to,
        ch_fwd_weight,
        ch_fwd_mid,
        ch_bwd_offsets,
        ch_bwd_to,
        ch_bwd_weight,
        ch_bwd_mid,
        shortcuts_added,
    )


def build_contraction_hierarchy(
    fwd_offsets: np.ndarray,
    fwd_to: np.ndarray,
    fwd_weight: np.ndarray,
    max_settled_sim: int = 25,
    max_settled_real: int = 75,
) -> CHResult:
    """Build exact Contraction Hierarchy for a CSR directed graph."""
    t0 = time.perf_counter()
    res = _build_ch_numba(fwd_offsets, fwd_to, fwd_weight, max_settled_sim, max_settled_real)
    elapsed = time.perf_counter() - t0
    (
        node_rank,
        ch_fwd_offsets,
        ch_fwd_to,
        ch_fwd_weight,
        ch_fwd_mid,
        ch_bwd_offsets,
        ch_bwd_to,
        ch_bwd_weight,
        ch_bwd_mid,
        shortcuts_added,
    ) = res
    print(
        f"[ch] Built Contraction Hierarchy in {elapsed:.2f}s | "
        f"shortcuts={shortcuts_added:,}, ch_fwd={len(ch_fwd_to):,}, ch_bwd={len(ch_bwd_to):,}"
    )
    return CHResult(
        node_rank=node_rank,
        ch_fwd_offsets=ch_fwd_offsets,
        ch_fwd_to=ch_fwd_to,
        ch_fwd_weight=ch_fwd_weight,
        ch_fwd_mid=ch_fwd_mid,
        ch_bwd_offsets=ch_bwd_offsets,
        ch_bwd_to=ch_bwd_to,
        ch_bwd_weight=ch_bwd_weight,
        ch_bwd_mid=ch_bwd_mid,
        shortcuts_added=int(shortcuts_added),
    )


@njit(cache=True)
def ch_query_dist(
    ch_fwd_offsets: np.ndarray,
    ch_fwd_to: np.ndarray,
    ch_fwd_weight: np.ndarray,
    ch_bwd_offsets: np.ndarray,
    ch_bwd_to: np.ndarray,
    ch_bwd_weight: np.ndarray,
    src: int,
    dst: int,
) -> tuple[float, int]:
    """Exact bidirectional upward CH query returning (distance, settled_nodes)."""
    if src == dst:
        return 0.0, 1
    n = ch_fwd_offsets.shape[0] - 1
    inf = np.float32(1e30)
    dist_f = np.full(n, inf, dtype=np.float32)
    dist_b = np.full(n, inf, dtype=np.float32)
    dist_f[src] = 0.0
    dist_b[dst] = 0.0

    fk = np.empty(65536, dtype=np.float32)
    fv = np.empty(65536, dtype=np.int32)
    bk = np.empty(65536, dtype=np.float32)
    bv = np.empty(65536, dtype=np.int32)
    fs = _pq_push(fk, fv, 0, np.float32(0.0), src)
    bs = _pq_push(bk, bv, 0, np.float32(0.0), dst)

    best = inf
    settled = 0

    while fs > 0 or bs > 0:
        if fs > 0 and (bs == 0 or fk[0] <= bk[0]):
            d, u, fs = _pq_pop(fk, fv, fs)
            if d > best:
                fs = 0
                continue
            if d > dist_f[u]:
                continue
            settled += 1
            if dist_b[u] < inf and d + dist_b[u] < best:
                best = np.float32(d + dist_b[u])
            for idx in range(ch_fwd_offsets[u], ch_fwd_offsets[u + 1]):
                v = int(ch_fwd_to[idx])
                nd = np.float32(d + ch_fwd_weight[idx])
                if nd < dist_f[v]:
                    dist_f[v] = nd
                    if dist_b[v] < inf and nd + dist_b[v] < best:
                        best = np.float32(nd + dist_b[v])
                    fs = _pq_push(fk, fv, fs, nd, v)
        else:
            d, u, bs = _pq_pop(bk, bv, bs)
            if d > best:
                bs = 0
                continue
            if d > dist_b[u]:
                continue
            settled += 1
            if dist_f[u] < inf and dist_f[u] + d < best:
                best = np.float32(dist_f[u] + d)
            for idx in range(ch_bwd_offsets[u], ch_bwd_offsets[u + 1]):
                v = int(ch_bwd_to[idx])
                nd = np.float32(d + ch_bwd_weight[idx])
                if nd < dist_b[v]:
                    dist_b[v] = nd
                    if dist_f[v] < inf and dist_f[v] + nd < best:
                        best = np.float32(dist_f[v] + nd)
                    bs = _pq_push(bk, bv, bs, nd, v)

    return float(best), settled
