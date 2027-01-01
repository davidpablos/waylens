//! Binary `.wlgraph` (v1) serializer, zero-dependency gzip parser, spatial snap, and CH X-Ray extractor.
//! Byte-for-byte compatible with the `.wlgraph.gz` packs generated on the `main` branch.

use std::io::{Read, Write};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

use crate::geo::{lat_to_mercator_y, lon_to_mercator_x};

pub const WLGR_MAGIC: u32 = 0x5247_4C57; // "WLGR" little-endian
pub const WLGR_VERSION: u32 = 1;
const HEADER_BYTES: usize = 64;

#[derive(Clone, Debug)]
pub struct WaylensGraph {
    pub num_nodes: usize,
    pub num_edges: usize,
    pub num_ch_fwd_edges: usize,
    pub num_ch_bwd_edges: usize,
    pub num_landmarks: usize,
    pub bbox: [f32; 4],
    pub max_rank: u32,
    pub max_speed_mps: f32,

    pub node_lon: Vec<f32>,
    pub node_lat: Vec<f32>,
    pub node_merc_x: Vec<f32>,
    pub node_merc_y: Vec<f32>,

    pub fwd_offsets: Vec<u32>,
    pub fwd_to: Vec<u32>,
    pub fwd_weight: Vec<f32>,
    pub fwd_length: Vec<f32>,
    pub fwd_road_class: Vec<u8>,

    pub rev_offsets: Vec<u32>,
    pub rev_from: Vec<u32>,
    pub rev_weight: Vec<f32>,

    pub landmark_nodes: Vec<u32>,
    pub dist_from_landmark: Vec<f32>, // [K * N]
    pub dist_to_landmark: Vec<f32>,   // [K * N]

    pub node_rank: Vec<u32>,
    pub ch_fwd_offsets: Vec<u32>,
    pub ch_fwd_to: Vec<u32>,
    pub ch_fwd_weight: Vec<f32>,
    pub ch_fwd_mid: Vec<i32>,

    pub ch_bwd_offsets: Vec<u32>,
    pub ch_bwd_to: Vec<u32>,
    pub ch_bwd_weight: Vec<f32>,
    pub ch_bwd_mid: Vec<i32>,
}

pub struct XrayGeometry {
    pub road_buffer: Vec<f32>,
    pub road_edge_count: usize,
    pub arc_buffer: Vec<f32>,
    pub arc_count: usize,
}

impl WaylensGraph {
    pub fn with_precomputed_mercator(mut self) -> Self {
        self.node_merc_x = self.node_lon.iter().map(|&x| lon_to_mercator_x(x)).collect();
        self.node_merc_y = self.node_lat.iter().map(|&y| lat_to_mercator_y(y)).collect();
        self
    }

    pub fn serialize(&self) -> Vec<u8> {
        let n = self.num_nodes;
        let e = self.num_edges;
        let ef = self.num_ch_fwd_edges;
        let eb = self.num_ch_bwd_edges;
        let k = self.num_landmarks;
        let rc_padded = (e + 3) & !3;

        let total_bytes = HEADER_BYTES
            + n * 8
            + (n + 1) * 4
            + e * 12
            + rc_padded
            + (n + 1) * 4
            + e * 8
            + k * 4
            + k * n * 8
            + n * 4
            + (n + 1) * 4
            + ef * 12
            + (n + 1) * 4
            + eb * 12;

        let mut out = Vec::with_capacity(total_bytes);

        let header: [u32; 16] = [
            WLGR_MAGIC,
            WLGR_VERSION,
            n as u32,
            e as u32,
            ef as u32,
            eb as u32,
            k as u32,
            self.bbox[0].to_bits(),
            self.bbox[1].to_bits(),
            self.bbox[2].to_bits(),
            self.bbox[3].to_bits(),
            self.max_rank,
            self.max_speed_mps.to_bits(),
            0,
            0,
            0,
        ];
        for word in header {
            out.extend_from_slice(&word.to_le_bytes());
        }

        write_f32s(&mut out, &self.node_lon);
        write_f32s(&mut out, &self.node_lat);
        write_u32s(&mut out, &self.fwd_offsets);
        write_u32s(&mut out, &self.fwd_to);
        write_f32s(&mut out, &self.fwd_weight);
        write_f32s(&mut out, &self.fwd_length);
        out.extend_from_slice(&self.fwd_road_class);
        out.resize(out.len() + (rc_padded - e), 0);
        write_u32s(&mut out, &self.rev_offsets);
        write_u32s(&mut out, &self.rev_from);
        write_f32s(&mut out, &self.rev_weight);
        write_u32s(&mut out, &self.landmark_nodes);
        write_f32s(&mut out, &self.dist_from_landmark);
        write_f32s(&mut out, &self.dist_to_landmark);
        write_u32s(&mut out, &self.node_rank);
        write_u32s(&mut out, &self.ch_fwd_offsets);
        write_u32s(&mut out, &self.ch_fwd_to);
        write_f32s(&mut out, &self.ch_fwd_weight);
        write_i32s(&mut out, &self.ch_fwd_mid);
        write_u32s(&mut out, &self.ch_bwd_offsets);
        write_u32s(&mut out, &self.ch_bwd_to);
        write_f32s(&mut out, &self.ch_bwd_weight);
        write_i32s(&mut out, &self.ch_bwd_mid);

        out
    }

    pub fn serialize_gzip(&self) -> Result<(usize, Vec<u8>), String> {
        let raw = self.serialize();
        let raw_len = raw.len();
        let mut encoder = GzEncoder::new(Vec::new(), Compression::new(6));
        encoder.write_all(&raw).map_err(|e| e.to_string())?;
        let gz = encoder.finish().map_err(|e| e.to_string())?;
        Ok((raw_len, gz))
    }

    /// Parse raw `.wlgraph` or gzip-compressed `.wlgraph.gz` bytes.
    pub fn from_bytes(input: &[u8]) -> Result<Self, String> {
        let owned;
        let raw: &[u8] = if input.len() >= 2 && input[0] == 0x1f && input[1] == 0x8b {
            let mut dec = GzDecoder::new(input);
            let mut buf = Vec::new();
            dec.read_to_end(&mut buf)
                .map_err(|e| format!("Failed to decompress .wlgraph.gz: {e}"))?;
            owned = buf;
            &owned
        } else {
            input
        };

        if raw.len() < HEADER_BYTES {
            return Err("Buffer too small for .wlgraph header".into());
        }

        let mut off = 0usize;
        let hdr = read_u32s(raw, &mut off, 16)?;
        if hdr[0] != WLGR_MAGIC {
            return Err(format!("Invalid .wlgraph magic: 0x{:08x}", hdr[0]));
        }
        if hdr[1] != WLGR_VERSION {
            return Err(format!("Unsupported .wlgraph version: {}", hdr[1]));
        }

        let n = hdr[2] as usize;
        let e = hdr[3] as usize;
        let ef = hdr[4] as usize;
        let eb = hdr[5] as usize;
        let k = hdr[6] as usize;
        let bbox = [
            f32::from_bits(hdr[7]),
            f32::from_bits(hdr[8]),
            f32::from_bits(hdr[9]),
            f32::from_bits(hdr[10]),
        ];
        let max_rank = hdr[11];
        let max_speed_mps = f32::from_bits(hdr[12]);

        let node_lon = read_f32s(raw, &mut off, n)?;
        let node_lat = read_f32s(raw, &mut off, n)?;
        let fwd_offsets = read_u32s(raw, &mut off, n + 1)?;
        let fwd_to = read_u32s(raw, &mut off, e)?;
        let fwd_weight = read_f32s(raw, &mut off, e)?;
        let fwd_length = read_f32s(raw, &mut off, e)?;

        let rc_padded = (e + 3) & !3;
        if off + rc_padded > raw.len() {
            return Err("Unexpected EOF reading road_class".into());
        }
        let fwd_road_class = raw[off..off + e].to_vec();
        off += rc_padded;

        let rev_offsets = read_u32s(raw, &mut off, n + 1)?;
        let rev_from = read_u32s(raw, &mut off, e)?;
        let rev_weight = read_f32s(raw, &mut off, e)?;

        let landmark_nodes = read_u32s(raw, &mut off, k)?;
        let dist_from_landmark = read_f32s(raw, &mut off, k * n)?;
        let dist_to_landmark = read_f32s(raw, &mut off, k * n)?;

        let node_rank = read_u32s(raw, &mut off, n)?;
        let ch_fwd_offsets = read_u32s(raw, &mut off, n + 1)?;
        let ch_fwd_to = read_u32s(raw, &mut off, ef)?;
        let ch_fwd_weight = read_f32s(raw, &mut off, ef)?;
        let ch_fwd_mid = read_i32s(raw, &mut off, ef)?;

        let ch_bwd_offsets = read_u32s(raw, &mut off, n + 1)?;
        let ch_bwd_to = read_u32s(raw, &mut off, eb)?;
        let ch_bwd_weight = read_f32s(raw, &mut off, eb)?;
        let ch_bwd_mid = read_i32s(raw, &mut off, eb)?;

        if off != raw.len() {
            return Err(format!(
                "Trailing bytes in .wlgraph: parsed {off}, total {}",
                raw.len()
            ));
        }

        let g = Self {
            num_nodes: n,
            num_edges: e,
            num_ch_fwd_edges: ef,
            num_ch_bwd_edges: eb,
            num_landmarks: k,
            bbox,
            max_rank,
            max_speed_mps,
            node_lon,
            node_lat,
            node_merc_x: Vec::new(),
            node_merc_y: Vec::new(),
            fwd_offsets,
            fwd_to,
            fwd_weight,
            fwd_length,
            fwd_road_class,
            rev_offsets,
            rev_from,
            rev_weight,
            landmark_nodes,
            dist_from_landmark,
            dist_to_landmark,
            node_rank,
            ch_fwd_offsets,
            ch_fwd_to,
            ch_fwd_weight,
            ch_fwd_mid,
            ch_bwd_offsets,
            ch_bwd_to,
            ch_bwd_weight,
            ch_bwd_mid,
        };
        Ok(g.with_precomputed_mercator())
    }

    pub fn snap_to_nearest_node(&self, lon: f32, lat: f32) -> usize {
        let cos_lat = (lat as f64).to_radians().cos() as f32;
        let mut best_idx = 0usize;
        let mut best_d2 = f32::INFINITY;
        for i in 0..self.num_nodes {
            let dx = (self.node_lon[i] - lon) * cos_lat;
            let dy = self.node_lat[i] - lat;
            let d2 = dx * dx + dy * dy;
            if d2 < best_d2 {
                best_d2 = d2;
                best_idx = i;
            }
        }
        best_idx
    }

    pub fn extract_ch_xray(&self, min_rank_ratio: f32) -> XrayGeometry {
        let min_rank = ((self.max_rank as f32) * min_rank_ratio).floor() as u32;
        let inv_max = 1.0f32 / (self.max_rank.max(1) as f32);

        let mut road_buffer = Vec::new();
        let mut arc_buffer = Vec::new();
        let mut road_edge_count = 0usize;
        let mut arc_count = 0usize;

        for u in 0..self.num_nodes {
            let ru = self.node_rank[u];
            if ru < min_rank {
                continue;
            }
            let x1 = self.node_merc_x[u];
            let y1 = self.node_merc_y[u];
            let r_u = (ru as f32) * inv_max;
            let start = self.ch_fwd_offsets[u] as usize;
            let end = self.ch_fwd_offsets[u + 1] as usize;
            for e in start..end {
                let v = self.ch_fwd_to[e] as usize;
                let x2 = self.node_merc_x[v];
                let y2 = self.node_merc_y[v];
                let r_norm = r_u.min((self.node_rank[v] as f32) * inv_max);
                if self.ch_fwd_mid[e] == -1 {
                    road_buffer.extend_from_slice(&[x1, y1, r_norm, r_norm, 0.0, x2, y2, r_norm, r_norm, 0.0]);
                    road_edge_count += 1;
                } else {
                    arc_buffer.extend_from_slice(&[x1, y1, x2, y2, 0.0, 0.0, r_norm, 2.0]);
                    arc_count += 1;
                }
            }
        }

        XrayGeometry {
            road_buffer,
            road_edge_count,
            arc_buffer,
            arc_count,
        }
    }
}

fn write_u32s(out: &mut Vec<u8>, slice: &[u32]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn write_i32s(out: &mut Vec<u8>, slice: &[i32]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn write_f32s(out: &mut Vec<u8>, slice: &[f32]) {
    for &v in slice {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn read_u32s(raw: &[u8], off: &mut usize, count: usize) -> Result<Vec<u32>, String> {
    let bytes = count.checked_mul(4).ok_or("Overflow")?;
    if *off + bytes > raw.len() {
        return Err("Unexpected EOF reading u32 array".into());
    }
    let mut out = Vec::with_capacity(count);
    for chunk in raw[*off..*off + bytes].chunks_exact(4) {
        out.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    *off += bytes;
    Ok(out)
}

fn read_i32s(raw: &[u8], off: &mut usize, count: usize) -> Result<Vec<i32>, String> {
    let bytes = count.checked_mul(4).ok_or("Overflow")?;
    if *off + bytes > raw.len() {
        return Err("Unexpected EOF reading i32 array".into());
    }
    let mut out = Vec::with_capacity(count);
    for chunk in raw[*off..*off + bytes].chunks_exact(4) {
        out.push(i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    *off += bytes;
    Ok(out)
}

fn read_f32s(raw: &[u8], off: &mut usize, count: usize) -> Result<Vec<f32>, String> {
    let bytes = count.checked_mul(4).ok_or("Overflow")?;
    if *off + bytes > raw.len() {
        return Err("Unexpected EOF reading f32 array".into());
    }
    let mut out = Vec::with_capacity(count);
    for chunk in raw[*off..*off + bytes].chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    *off += bytes;
    Ok(out)
}
