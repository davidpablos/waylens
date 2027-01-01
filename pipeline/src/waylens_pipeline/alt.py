"""ALT (A* + Landmarks + Triangle Inequality) precomputation accelerated with Numba."""

from __future__ import annotations

import time
import numpy as np
from numba import njit


@njit(cache=True)
def _heap_push(heap_d: np.ndarray, heap_u: np.ndarray, size: int, d: float, u: int) -> int:
    i = size
    heap_d[i] = d
    heap_u[i] = u
    size += 1
    while i > 0:
        parent = (i - 1) >> 1
        if heap_d[parent] <= heap_d[i]:
            break
        heap_d[i], heap_d[parent] = heap_d[parent], heap_d[i]
        heap_u[i], heap_u[parent] = heap_u[parent], heap_u[i]
        i = parent
    return size


@njit(cache=True)
def _heap_pop(heap_d: np.ndarray, heap_u: np.ndarray, size: int) -> tuple[float, int, int]:
    d = heap_d[0]
    u = heap_u[0]
    size -= 1
    if size > 0:
        heap_d[0] = heap_d[size]
        heap_u[0] = heap_u[size]
        i = 0
        while True:
            left = (i << 1) + 1
            right = left + 1
            smallest = i
            if left < size and heap_d[left] < heap_d[smallest]:
                smallest = left
            if right < size and heap_d[right] < heap_d[smallest]:
                smallest = right
            if smallest == i:
                break
            heap_d[i], heap_d[smallest] = heap_d[smallest], heap_d[i]
            heap_u[i], heap_u[smallest] = heap_u[smallest], heap_u[i]
            i = smallest
    return d, u, size


@njit(cache=True)
def dijkstra_all(
    offsets: np.ndarray,
    targets: np.ndarray,
    weights: np.ndarray,
    source: int,
) -> np.ndarray:
    """Single-source shortest paths to all nodes in a CSR graph."""
    n = offsets.shape[0] - 1
    inf = np.float32(1e30)
    dist = np.full(n, inf, dtype=np.float32)
    dist[source] = np.float32(0.0)

    cap = max(64, targets.shape[0] + n)
    heap_d = np.empty(cap, dtype=np.float32)
    heap_u = np.empty(cap, dtype=np.int32)
    hsize = 0
    hsize = _heap_push(heap_d, heap_u, hsize, np.float32(0.0), source)

    while hsize > 0:
        d, u, hsize = _heap_pop(heap_d, heap_u, hsize)
        if d > dist[u]:
            continue
        start = offsets[u]
        end = offsets[u + 1]
        for idx in range(start, end):
            v = targets[idx]
            nd = np.float32(d + weights[idx])
            if nd < dist[v]:
                dist[v] = nd
                if hsize >= cap:
                    # Grow heap if needed
                    new_cap = cap * 2
                    new_d = np.empty(new_cap, dtype=np.float32)
                    new_u = np.empty(new_cap, dtype=np.int32)
                    new_d[:cap] = heap_d
                    new_u[:cap] = heap_u
                    heap_d = new_d
                    heap_u = new_u
                    cap = new_cap
                hsize = _heap_push(heap_d, heap_u, hsize, nd, v)
    return dist


def compute_alt_landmarks(
    fwd_offsets: np.ndarray,
    fwd_to: np.ndarray,
    fwd_weight: np.ndarray,
    rev_offsets: np.ndarray,
    rev_from: np.ndarray,
    rev_weight: np.ndarray,
    num_landmarks: int = 12,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Select well-distributed landmarks via farthest-point sampling and compute from/to tables."""
    t0 = time.perf_counter()
    n = fwd_offsets.shape[0] - 1
    k = min(num_landmarks, n)

    landmark_nodes = np.empty(k, dtype=np.uint32)
    dist_from = np.empty((k, n), dtype=np.float32)
    dist_to = np.empty((k, n), dtype=np.float32)

    # Start from node farthest from node 0 so the first landmark lies on the city perimeter
    d0 = dijkstra_all(fwd_offsets, fwd_to, fwd_weight, 0)
    first = int(np.argmax(d0))
    min_dist_to_set = np.full(n, np.float32(1e30), dtype=np.float32)

    current = first
    for i in range(k):
        landmark_nodes[i] = current
        df = dijkstra_all(fwd_offsets, fwd_to, fwd_weight, current)
        dt = dijkstra_all(rev_offsets, rev_from, rev_weight, current)
        dist_from[i] = df
        dist_to[i] = dt
        # Symmetrized distance to landmark set encourages spread around perimeter
        sym = 0.5 * (df + dt)
        np.minimum(min_dist_to_set, sym, out=min_dist_to_set)
        min_dist_to_set[current] = -1.0
        current = int(np.argmax(min_dist_to_set))

    elapsed = time.perf_counter() - t0
    print(f"[alt] Selected {k} perimeter landmarks & computed {2 * k} SSSP trees in {elapsed:.2f}s")
    return landmark_nodes, dist_from, dist_to
