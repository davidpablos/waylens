"""Binary .wlgraph (v1) serializer and reader for Waylens."""

from __future__ import annotations

import gzip
import struct
from dataclasses import dataclass
from pathlib import Path

import numpy as np

MAGIC = 0x52474C57  # "WLGR" in little-endian
VERSION = 1
HEADER_U32_COUNT = 16
HEADER_BYTES = HEADER_U32_COUNT * 4


@dataclass
class WaylensGraph:
    node_lon: np.ndarray          # float32 [N]
    node_lat: np.ndarray          # float32 [N]
    fwd_offsets: np.ndarray       # uint32 [N + 1]
    fwd_to: np.ndarray            # uint32 [E]
    fwd_weight: np.ndarray        # float32 [E]  (seconds)
    fwd_length: np.ndarray        # float32 [E]  (meters)
    fwd_road_class: np.ndarray    # uint8 [E]
    rev_offsets: np.ndarray       # uint32 [N + 1]
    rev_from: np.ndarray          # uint32 [E]
    rev_weight: np.ndarray        # float32 [E]
    landmark_nodes: np.ndarray    # uint32 [K]
    dist_from_landmark: np.ndarray  # float32 [K, N]
    dist_to_landmark: np.ndarray    # float32 [K, N]
    node_rank: np.ndarray         # uint32 [N]
    ch_fwd_offsets: np.ndarray    # uint32 [N + 1]
    ch_fwd_to: np.ndarray         # uint32 [Ef]
    ch_fwd_weight: np.ndarray     # float32 [Ef]
    ch_fwd_mid: np.ndarray        # int32 [Ef]
    ch_bwd_offsets: np.ndarray    # uint32 [N + 1]
    ch_bwd_to: np.ndarray         # uint32 [Eb]
    ch_bwd_weight: np.ndarray     # float32 [Eb]
    ch_bwd_mid: np.ndarray        # int32 [Eb]
    max_speed_mps: float

    @property
    def num_nodes(self) -> int:
        return int(self.node_lon.shape[0])

    @property
    def num_edges(self) -> int:
        return int(self.fwd_to.shape[0])

    @property
    def num_ch_fwd_edges(self) -> int:
        return int(self.ch_fwd_to.shape[0])

    @property
    def num_ch_bwd_edges(self) -> int:
        return int(self.ch_bwd_to.shape[0])

    @property
    def num_landmarks(self) -> int:
        return int(self.landmark_nodes.shape[0])


def _f32_to_u32(val: float) -> int:
    return struct.unpack("<I", struct.pack("<f", float(val)))[0]


def _u32_to_f32(val: int) -> float:
    return struct.unpack("<f", struct.pack("<I", int(val)))[0]


def serialize_graph(g: WaylensGraph) -> bytes:
    n = g.num_nodes
    e = g.num_edges
    ef = g.num_ch_fwd_edges
    eb = g.num_ch_bwd_edges
    k = g.num_landmarks

    bbox_min_lon = float(np.min(g.node_lon)) if n else 0.0
    bbox_min_lat = float(np.min(g.node_lat)) if n else 0.0
    bbox_max_lon = float(np.max(g.node_lon)) if n else 0.0
    bbox_max_lat = float(np.max(g.node_lat)) if n else 0.0
    max_rank = int(np.max(g.node_rank)) if n else 0

    header = struct.pack(
        "<16I",
        MAGIC,
        VERSION,
        n,
        e,
        ef,
        eb,
        k,
        _f32_to_u32(bbox_min_lon),
        _f32_to_u32(bbox_min_lat),
        _f32_to_u32(bbox_max_lon),
        _f32_to_u32(bbox_max_lat),
        max_rank,
        _f32_to_u32(g.max_speed_mps),
        0,
        0,
        0,
    )

    pad_len = ((e + 3) & ~3) - e
    road_class_padded = np.ascontiguousarray(g.fwd_road_class, dtype="<u1").tobytes() + (b"\x00" * pad_len)

    parts = [
        header,
        np.ascontiguousarray(g.node_lon, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.node_lat, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.fwd_offsets, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.fwd_to, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.fwd_weight, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.fwd_length, dtype="<f4").tobytes(),
        road_class_padded,
        np.ascontiguousarray(g.rev_offsets, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.rev_from, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.rev_weight, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.landmark_nodes, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.dist_from_landmark, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.dist_to_landmark, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.node_rank, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.ch_fwd_offsets, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.ch_fwd_to, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.ch_fwd_weight, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.ch_fwd_mid, dtype="<i4").tobytes(),
        np.ascontiguousarray(g.ch_bwd_offsets, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.ch_bwd_to, dtype="<u4").tobytes(),
        np.ascontiguousarray(g.ch_bwd_weight, dtype="<f4").tobytes(),
        np.ascontiguousarray(g.ch_bwd_mid, dtype="<i4").tobytes(),
    ]
    return b"".join(parts)


def write_graph(g: WaylensGraph, path: Path, compress: bool = True) -> tuple[int, int]:
    """Write .wlgraph (optionally gzipped) and return (raw_bytes, written_bytes)."""
    raw = serialize_graph(g)
    path.parent.mkdir(parents=True, exist_ok=True)
    if compress:
        data = gzip.compress(raw, compresslevel=6)
        path.write_bytes(data)
        return len(raw), len(data)
    path.write_bytes(raw)
    return len(raw), len(raw)


def read_graph(path: Path) -> WaylensGraph:
    raw = path.read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)

    hdr = struct.unpack_from("<16I", raw, 0)
    magic, version, n, e, ef, eb, k = hdr[:7]
    if magic != MAGIC:
        raise ValueError(f"Invalid magic: {hex(magic)}")
    if version != VERSION:
        raise ValueError(f"Unsupported version: {version}")
    max_speed_mps = _u32_to_f32(hdr[12])

    off = HEADER_BYTES

    def take(dtype: str, count: int) -> np.ndarray:
        nonlocal off
        arr = np.frombuffer(raw, dtype=dtype, count=count, offset=off).copy()
        off += arr.nbytes
        return arr

    node_lon = take("<f4", n)
    node_lat = take("<f4", n)
    fwd_offsets = take("<u4", n + 1)
    fwd_to = take("<u4", e)
    fwd_weight = take("<f4", e)
    fwd_length = take("<f4", e)
    fwd_road_class = np.frombuffer(raw, dtype="<u1", count=e, offset=off).copy()
    off += (e + 3) & ~3
    rev_offsets = take("<u4", n + 1)
    rev_from = take("<u4", e)
    rev_weight = take("<f4", e)
    landmark_nodes = take("<u4", k)
    dist_from_landmark = take("<f4", k * n).reshape((k, n))
    dist_to_landmark = take("<f4", k * n).reshape((k, n))
    node_rank = take("<u4", n)
    ch_fwd_offsets = take("<u4", n + 1)
    ch_fwd_to = take("<u4", ef)
    ch_fwd_weight = take("<f4", ef)
    ch_fwd_mid = take("<i4", ef)
    ch_bwd_offsets = take("<u4", n + 1)
    ch_bwd_to = take("<u4", eb)
    ch_bwd_weight = take("<f4", eb)
    ch_bwd_mid = take("<i4", eb)

    if off != len(raw):
        raise ValueError(f"Trailing bytes: parsed {off}, total {len(raw)}")

    return WaylensGraph(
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
        landmark_nodes=landmark_nodes,
        dist_from_landmark=dist_from_landmark,
        dist_to_landmark=dist_to_landmark,
        node_rank=node_rank,
        ch_fwd_offsets=ch_fwd_offsets,
        ch_fwd_to=ch_fwd_to,
        ch_fwd_weight=ch_fwd_weight,
        ch_fwd_mid=ch_fwd_mid,
        ch_bwd_offsets=ch_bwd_offsets,
        ch_bwd_to=ch_bwd_to,
        ch_bwd_weight=ch_bwd_weight,
        ch_bwd_mid=ch_bwd_mid,
        max_speed_mps=max_speed_mps,
    )
