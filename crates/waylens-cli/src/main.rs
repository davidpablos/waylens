//! `waylens-build` — Pure-Rust offline city compiler for Waylens.

mod cities;
mod osm;

use std::path::{Path, PathBuf};
use std::time::Instant;

use clap::Parser;
use serde::{Deserialize, Serialize};
use waylens_core::alt::{compute_alt_landmarks, dijkstra_all};
use waylens_core::ch::build_contraction_hierarchy;
use waylens_core::format::WaylensGraph;
use waylens_core::routing::{run_algorithm, Algorithm, RoutingScratch};

use crate::cities::{find_city, PresetSpec};

#[derive(Parser)]
#[command(
    name = "waylens-build",
    about = "Build a Waylens binary city pack (.wlgraph.gz + .meta.json) in pure Rust."
)]
struct Args {
    /// Built-in city preset (madrid, barcelona, paris, manhattan)
    #[arg(long)]
    city: Option<String>,
    /// Slug ID for a custom city (e.g. seville, tokyo)
    #[arg(long)]
    custom_id: Option<String>,
    /// Display name for a custom city
    #[arg(long)]
    name: Option<String>,
    /// Country label for a custom city
    #[arg(long, default_value = "")]
    country: String,
    /// Center latitude for custom city
    #[arg(long)]
    lat: Option<f64>,
    /// Center longitude for custom city
    #[arg(long)]
    lon: Option<f64>,
    /// Radius in meters around center
    #[arg(long)]
    dist_m: Option<u32>,
    /// Number of ALT perimeter landmarks
    #[arg(long, default_value_t = 12)]
    landmarks: usize,
    /// Output data directory
    #[arg(long, default_value = "data")]
    out_dir: PathBuf,
    /// Local cache directory for raw Overpass responses
    #[arg(long, default_value = "cache")]
    cache_dir: PathBuf,
    /// Number of random routes to cross-verify CH against Dijkstra
    #[arg(long, default_value_t = 40)]
    verify_samples: usize,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    #[serde(rename = "defaultCity")]
    default_city: String,
    cities: Vec<ManifestEntry>,
}

#[derive(Serialize, Deserialize, Clone)]
struct ManifestEntry {
    id: String,
    name: String,
    country: String,
    #[serde(rename = "metaUrl")]
    meta_url: String,
    nodes: usize,
    edges: usize,
    #[serde(rename = "gzipBytes")]
    gzip_bytes: usize,
}

#[derive(Serialize)]
struct PresetOut {
    id: String,
    name: String,
    name_en: String,
    subtitle: String,
    #[serde(rename = "fromNode")]
    from_node: usize,
    #[serde(rename = "toNode")]
    to_node: usize,
    from: [f32; 2],
    to: [f32; 2],
}

fn update_manifest(out_dir: &Path, entry: ManifestEntry) -> Result<PathBuf, String> {
    let path = out_dir.join("cities.json");
    let mut manifest = if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        serde_json::from_str::<Manifest>(&raw).map_err(|e| e.to_string())?
    } else {
        Manifest {
            default_city: entry.id.clone(),
            cities: Vec::new(),
        }
    };

    manifest.cities.retain(|c| c.id != entry.id);
    manifest.cities.push(entry);
    let def = manifest.default_city.clone();
    manifest.cities.sort_by(|a, b| {
        let ka = if a.id == def { 0 } else { 1 };
        let kb = if b.id == def { 0 } else { 1 };
        ka.cmp(&kb).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let json = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    std::fs::write(&path, format!("{json}\n")).map_err(|e| e.to_string())?;
    Ok(path)
}

fn default_presets(g: &WaylensGraph, city_name: &str) -> Vec<PresetOut> {
    let [min_lon, min_lat, max_lon, max_lat] = g.bbox;
    let cx = 0.5 * (min_lon + max_lon);
    let cy = 0.5 * (min_lat + max_lat);
    let dx = (max_lon - min_lon) * 0.32;
    let dy = (max_lat - min_lat) * 0.32;

    let specs = [
        ("center-north", format!("Centro → Norte ({city_name})"), format!("Center → North ({city_name})"), [cx, cy - dy * 0.25], [cx + dx * 0.15, cy + dy]),
        ("west-east", format!("Oeste → Este ({city_name})"), format!("West → East ({city_name})"), [cx - dx, cy], [cx + dx, cy]),
        ("south-north", format!("Sur → Norte ({city_name})"), format!("South → North ({city_name})"), [cx - dx * 0.2, cy - dy], [cx + dx * 0.2, cy + dy]),
    ];

    specs
        .into_iter()
        .map(|(id, name, name_en, p_from, p_to)| {
            let fn_id = g.snap_to_nearest_node(p_from[0], p_from[1]);
            let tn_id = g.snap_to_nearest_node(p_to[0], p_to[1]);
            PresetOut {
                id: id.to_string(),
                name,
                name_en,
                subtitle: String::new(),
                from_node: fn_id,
                to_node: tn_id,
                from: [g.node_lon[fn_id], g.node_lat[fn_id]],
                to: [g.node_lon[tn_id], g.node_lat[tn_id]],
            }
        })
        .collect()
}

fn main() {
    let args = Args::parse();

    let (city_id, city_name, country, center, dist_m, zoom, curated): (
        String,
        String,
        String,
        (f64, f64),
        u32,
        f32,
        Option<&'static [PresetSpec]>,
    ) = if let Some(custom_id) = args.custom_id {
        let lat = args.lat.expect("--custom-id requires --lat");
        let lon = args.lon.expect("--custom-id requires --lon");
        let id = custom_id.trim().to_lowercase();
        let name = args.name.unwrap_or_else(|| id.clone());
        let country = if args.country.is_empty() { "Custom".into() } else { args.country };
        (id, name, country, (lat, lon), args.dist_m.unwrap_or(8_000), 12.4, None)
    } else {
        let cid = args.city.unwrap_or_else(|| "madrid".into());
        let cfg = find_city(&cid).unwrap_or_else(|| panic!("Unknown city preset: {cid}"));
        (
            cfg.id.to_string(),
            cfg.name.to_string(),
            cfg.country.to_string(),
            cfg.center,
            args.dist_m.unwrap_or(cfg.dist_m),
            cfg.zoom,
            Some(cfg.presets),
        )
    };

    let cache_file = args.cache_dir.join(format!("{city_id}.overpass.json"));
    let raw = osm::fetch_city_graph(center, dist_m, &cache_file).expect("OSM fetch failed");

    let t_alt = Instant::now();
    let alt = compute_alt_landmarks(
        &raw.fwd_offsets,
        &raw.fwd_to,
        &raw.fwd_weight,
        &raw.rev_offsets,
        &raw.rev_from,
        &raw.rev_weight,
        args.landmarks,
    );
    println!(
        "[alt] Built {} landmarks ({} SSSP trees) in {:.2}s",
        alt.landmark_nodes.len(),
        alt.landmark_nodes.len() * 2,
        t_alt.elapsed().as_secs_f64()
    );

    let t_ch = Instant::now();
    let ch = build_contraction_hierarchy(&raw.fwd_offsets, &raw.fwd_to, &raw.fwd_weight, 25, 75);
    println!(
        "[ch] Built Contraction Hierarchy in {:.2}s | shortcuts={}, ch_fwd={}, ch_bwd={}",
        t_ch.elapsed().as_secs_f64(),
        ch.shortcuts_added,
        ch.ch_fwd_to.len(),
        ch.ch_bwd_to.len()
    );

    let min_lon = raw.node_lon.iter().copied().fold(f32::INFINITY, f32::min);
    let min_lat = raw.node_lat.iter().copied().fold(f32::INFINITY, f32::min);
    let max_lon = raw.node_lon.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let max_lat = raw.node_lat.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let n = raw.node_lon.len();

    let graph = WaylensGraph {
        num_nodes: n,
        num_edges: raw.fwd_to.len(),
        num_ch_fwd_edges: ch.ch_fwd_to.len(),
        num_ch_bwd_edges: ch.ch_bwd_to.len(),
        num_landmarks: alt.landmark_nodes.len(),
        bbox: [min_lon, min_lat, max_lon, max_lat],
        max_rank: (n.saturating_sub(1)) as u32,
        max_speed_mps: raw.max_speed_mps,
        node_lon: raw.node_lon,
        node_lat: raw.node_lat,
        node_merc_x: Vec::new(),
        node_merc_y: Vec::new(),
        fwd_offsets: raw.fwd_offsets,
        fwd_to: raw.fwd_to,
        fwd_weight: raw.fwd_weight,
        fwd_length: raw.fwd_length,
        fwd_road_class: raw.fwd_road_class,
        rev_offsets: raw.rev_offsets,
        rev_from: raw.rev_from,
        rev_weight: raw.rev_weight,
        landmark_nodes: alt.landmark_nodes,
        dist_from_landmark: alt.dist_from_landmark,
        dist_to_landmark: alt.dist_to_landmark,
        node_rank: ch.node_rank,
        ch_fwd_offsets: ch.ch_fwd_offsets,
        ch_fwd_to: ch.ch_fwd_to,
        ch_fwd_weight: ch.ch_fwd_weight,
        ch_fwd_mid: ch.ch_fwd_mid,
        ch_bwd_offsets: ch.ch_bwd_offsets,
        ch_bwd_to: ch.ch_bwd_to,
        ch_bwd_weight: ch.ch_bwd_weight,
        ch_bwd_mid: ch.ch_bwd_mid,
    }
    .with_precomputed_mercator();

    // Cross-verify CH against Dijkstra
    let mut scratch = RoutingScratch::new(n);
    let mut seed: u32 = 42;
    let mut max_err = 0.0f64;
    let mut sum_dijk = 0.0f64;
    let mut sum_ch = 0.0f64;
    for _ in 0..args.verify_samples {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let s = (seed as usize) % n;
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let t = (seed as usize) % n;

        let d_all = dijkstra_all(&graph.fwd_offsets, &graph.fwd_to, &graph.fwd_weight, s);
        let ref_d = d_all[t] as f64;
        let ch_res = run_algorithm(Algorithm::Ch, &graph, &mut scratch, s, t, false);
        let err = (ref_d - ch_res.travel_time_sec).abs();
        max_err = max_err.max(err);
        assert!(err < 0.05, "CH mismatch on ({s}->{t}): ref={ref_d}, ch={}", ch_res.travel_time_sec);
        sum_dijk += d_all.iter().filter(|&&d| (d as f64) <= ref_d).count() as f64;
        sum_ch += ch_res.nodes_settled as f64;
    }
    let avg_dijk = sum_dijk / (args.verify_samples.max(1) as f64);
    let avg_ch = sum_ch / (args.verify_samples.max(1) as f64);
    let speedup = avg_dijk / avg_ch.max(1.0);
    println!(
        "[verify] {} routes PASSED | max_err={max_err:.6}s | avg Dijkstra={avg_dijk:.0} vs CH={avg_ch:.0} ({speedup:.1}x fewer nodes!)",
        args.verify_samples
    );

    std::fs::create_dir_all(&args.out_dir).expect("create out_dir");
    let (raw_bytes, gz_bytes_vec) = graph.serialize_gzip().expect("serialize_gzip");
    let gz_bytes = gz_bytes_vec.len();
    let bin_path = args.out_dir.join(format!("{city_id}.wlgraph.gz"));
    std::fs::write(&bin_path, &gz_bytes_vec).expect("write .wlgraph.gz");
    println!(
        "[out] Wrote {} ({:.2} MB gzipped, {:.2} MB raw)",
        bin_path.display(),
        gz_bytes as f64 / 1e6,
        raw_bytes as f64 / 1e6
    );

    let presets: Vec<PresetOut> = match curated {
        Some(specs) => specs
            .iter()
            .map(|p| {
                let fn_id = graph.snap_to_nearest_node(p.from[0], p.from[1]);
                let tn_id = graph.snap_to_nearest_node(p.to[0], p.to[1]);
                PresetOut {
                    id: p.id.to_string(),
                    name: p.name.to_string(),
                    name_en: p.name_en.to_string(),
                    subtitle: p.subtitle.to_string(),
                    from_node: fn_id,
                    to_node: tn_id,
                    from: [graph.node_lon[fn_id], graph.node_lat[fn_id]],
                    to: [graph.node_lon[tn_id], graph.node_lat[tn_id]],
                }
            })
            .collect(),
        None => default_presets(&graph, &city_name),
    };

    let meta = serde_json::json!({
        "id": city_id,
        "name": city_name,
        "country": country,
        "graphUrl": format!("data/{city_id}.wlgraph.gz"),
        "initialView": { "lon": center.1, "lat": center.0, "zoom": zoom, "pitch": 0, "bearing": 0 },
        "bbox": graph.bbox,
        "stats": {
            "nodes": graph.num_nodes,
            "edges": graph.num_edges,
            "chFwdEdges": graph.num_ch_fwd_edges,
            "chBwdEdges": graph.num_ch_bwd_edges,
            "shortcuts": ch.shortcuts_added,
            "landmarks": graph.num_landmarks,
            "maxSpeedKph": ((graph.max_speed_mps * 3.6) * 10.0).round() / 10.0,
            "rawBytes": raw_bytes,
            "gzipBytes": gz_bytes,
            "verified_samples": args.verify_samples,
            "max_abs_error_s": (max_err * 1e6).round() / 1e6,
            "avg_dijkstra_settled": avg_dijk.round(),
            "avg_ch_settled": avg_ch.round(),
            "avg_ch_node_speedup": (speedup * 10.0).round() / 10.0,
        },
        "presets": presets,
    });

    let meta_path = args.out_dir.join(format!("{city_id}.meta.json"));
    std::fs::write(&meta_path, format!("{}\n", serde_json::to_string_pretty(&meta).unwrap()))
        .expect("write meta.json");
    println!("[out] Wrote {}", meta_path.display());

    let manifest = update_manifest(
        &args.out_dir,
        ManifestEntry {
            id: city_id,
            name: city_name,
            country,
            meta_url: format!("data/{}.meta.json", meta["id"].as_str().unwrap()),
            nodes: graph.num_nodes,
            edges: graph.num_edges,
            gzip_bytes: gz_bytes,
        },
    )
    .expect("update cities.json");
    println!("[out] Updated {}", manifest.display());
}
