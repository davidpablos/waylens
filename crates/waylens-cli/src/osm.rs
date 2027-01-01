//! Pure-Rust OpenStreetMap drivable road fetcher via Overpass API + iterative Tarjan SCC cleanup.

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;
use waylens_core::geo::haversine_meters;

pub struct RawCityGraph {
    pub node_lon: Vec<f32>,
    pub node_lat: Vec<f32>,
    pub fwd_offsets: Vec<u32>,
    pub fwd_to: Vec<u32>,
    pub fwd_weight: Vec<f32>,
    pub fwd_length: Vec<f32>,
    pub fwd_road_class: Vec<u8>,
    pub rev_offsets: Vec<u32>,
    pub rev_from: Vec<u32>,
    pub rev_weight: Vec<f32>,
    pub max_speed_mps: f32,
}

#[derive(Deserialize)]
struct OverpassResponse {
    elements: Vec<OverpassElement>,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum OverpassElement {
    #[serde(rename = "node")]
    Node { id: i64, lat: f64, lon: f64 },
    #[serde(rename = "way")]
    Way {
        nodes: Vec<i64>,
        #[serde(default)]
        tags: HashMap<String, String>,
    },
    #[serde(other)]
    Other,
}

fn highway_speed_and_class(hw: &str) -> (f64, u8) {
    match hw {
        "motorway" => (100.0, 4),
        "motorway_link" => (60.0, 4),
        "trunk" => (85.0, 4),
        "trunk_link" => (55.0, 4),
        "primary" => (50.0, 3),
        "primary_link" => (40.0, 3),
        "secondary" => (45.0, 2),
        "secondary_link" => (35.0, 2),
        "tertiary" => (35.0, 1),
        "tertiary_link" => (30.0, 1),
        "unclassified" => (30.0, 0),
        "residential" => (25.0, 0),
        "living_street" => (15.0, 0),
        _ => (28.0, 0),
    }
}

fn parse_speed_kph(tags: &HashMap<String, String>, hw: &str) -> (f64, u8) {
    let (default_kph, rc) = highway_speed_and_class(hw);
    let Some(raw) = tags.get("maxspeed") else {
        return (default_kph, rc);
    };
    let num_str: String = raw
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    if let Ok(mut spd) = num_str.parse::<f64>() {
        if raw.to_ascii_lowercase().contains("mph") {
            spd *= 1.60934;
        }
        return (spd.clamp(10.0, 120.0), rc);
    }
    (default_kph, rc)
}

/// Iterative Tarjan's Strongly Connected Components algorithm returning the node set of the largest SCC.
fn largest_scc(n: usize, adj: &[Vec<usize>]) -> Vec<usize> {
    let mut index = 0u32;
    let mut indices = vec![u32::MAX; n];
    let mut lowlink = vec![0u32; n];
    let mut on_stack = vec![false; n];
    let mut stack = Vec::new();
    let mut best: Vec<usize> = Vec::new();

    for start in 0..n {
        if indices[start] != u32::MAX {
            continue;
        }
        let mut call_stack: Vec<(usize, usize)> = vec![(start, 0)];
        indices[start] = index;
        lowlink[start] = index;
        index += 1;
        stack.push(start);
        on_stack[start] = true;

        while let Some((u, next_i)) = call_stack.last_mut() {
            let u_val = *u;
            if *next_i < adj[u_val].len() {
                let v = adj[u_val][*next_i];
                *next_i += 1;
                if indices[v] == u32::MAX {
                    indices[v] = index;
                    lowlink[v] = index;
                    index += 1;
                    stack.push(v);
                    on_stack[v] = true;
                    call_stack.push((v, 0));
                } else if on_stack[v] {
                    lowlink[u_val] = lowlink[u_val].min(indices[v]);
                }
            } else {
                call_stack.pop();
                if let Some((parent, _)) = call_stack.last() {
                    lowlink[*parent] = lowlink[*parent].min(lowlink[u_val]);
                }
                if lowlink[u_val] == indices[u_val] {
                    let mut comp = Vec::new();
                    while let Some(w) = stack.pop() {
                        on_stack[w] = false;
                        comp.push(w);
                        if w == u_val {
                            break;
                        }
                    }
                    if comp.len() > best.len() {
                        best = comp;
                    }
                }
            }
        }
    }
    best
}

pub fn fetch_city_graph(center: (f64, f64), dist_m: u32, cache_path: &Path) -> Result<RawCityGraph, String> {
    let raw_json = if cache_path.exists() {
        println!("[osm] Loading cached Overpass JSON from {}...", cache_path.display());
        std::fs::read_to_string(cache_path).map_err(|e| e.to_string())?
    } else {
        let (lat, lon) = center;
        let dlat = (dist_m as f64) / 111_320.0;
        let dlon = (dist_m as f64) / (111_320.0 * lat.to_radians().cos().max(0.1));
        let query = format!(
            "[out:json][timeout:90];\
             way[\"highway\"~\"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street)$\"]\
             [\"access\"!~\"^(private|no)$\"]\
             ({:.6},{:.6},{:.6},{:.6});\
             (._;>;);\
             out body;",
            lat - dlat,
            lon - dlon,
            lat + dlat,
            lon + dlon
        );

        println!("[osm] Querying Overpass API around ({lat:.4}, {lon:.4}) r={dist_m}m...");
        let resp = ureq::post("https://overpass-api.de/api/interpreter")
            .set("User-Agent", "Waylens-Rust-CLI/1.0")
            .send_form(&[("data", &query)])
            .map_err(|e| format!("Overpass request failed: {e}"))?;
        let text = resp.into_string().map_err(|e| e.to_string())?;
        if let Some(parent) = cache_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(cache_path, &text).map_err(|e| e.to_string())?;
        println!("[osm] Cached Overpass JSON to {}", cache_path.display());
        text
    };

    let parsed: OverpassResponse =
        serde_json::from_str(&raw_json).map_err(|e| format!("Invalid Overpass JSON: {e}"))?;

    let mut osm_coords: HashMap<i64, (f32, f32)> = HashMap::new();
    let mut ways: Vec<(Vec<i64>, HashMap<String, String>)> = Vec::new();
    for el in parsed.elements {
        match el {
            OverpassElement::Node { id, lat, lon } => {
                osm_coords.insert(id, (lon as f32, lat as f32));
            }
            OverpassElement::Way { nodes, tags } => {
                if nodes.len() >= 2 {
                    ways.push((nodes, tags));
                }
            }
            OverpassElement::Other => {}
        }
    }

    // Assign temporary compact IDs to nodes referenced by drivable ways
    let mut node_to_tmp: HashMap<i64, usize> = HashMap::new();
    let mut tmp_coords: Vec<(f32, f32)> = Vec::new();
    let mut get_id = |osm_id: i64| -> Option<(usize, (f32, f32))> {
        if let Some(&id) = node_to_tmp.get(&osm_id) {
            return Some((id, tmp_coords[id]));
        }
        let &coord = osm_coords.get(&osm_id)?;
        let id = tmp_coords.len();
        tmp_coords.push(coord);
        node_to_tmp.insert(osm_id, id);
        Some((id, coord))
    };

    let mut raw_edges: HashMap<(usize, usize), (f32, f32, u8)> = HashMap::new();
    for (nodes, tags) in ways {
        let hw = tags.get("highway").map(|s| s.as_str()).unwrap_or("residential");
        let (speed_kph, road_class) = parse_speed_kph(&tags, hw);
        let eff_mps = (speed_kph / 3.6) * 0.85;

        let oneway = tags.get("oneway").map(|s| s.as_str()).unwrap_or("");
        let is_roundabout = tags.get("junction").map(|s| s.as_str()) == Some("roundabout");
        let forward_only =
            matches!(oneway, "yes" | "true" | "1") || is_roundabout || hw == "motorway" || hw == "motorway_link";
        let reverse_only = oneway == "-1";

        for win in nodes.windows(2) {
            let (Some((u, (lon1, lat1))), Some((v, (lon2, lat2)))) = (get_id(win[0]), get_id(win[1])) else {
                continue;
            };
            if u == v {
                continue;
            }
            let len_m = haversine_meters(lon1, lat1, lon2, lat2).max(0.5);
            let travel_s = (len_m / eff_mps).max(0.05) as f32;
            let len_f = len_m as f32;

            let mut add = |a: usize, b: usize| {
                raw_edges
                    .entry((a, b))
                    .and_modify(|e| {
                        if travel_s < e.0 {
                            *e = (travel_s, len_f, road_class);
                        }
                    })
                    .or_insert((travel_s, len_f, road_class));
            };

            if reverse_only {
                add(v, u);
            } else if forward_only {
                add(u, v);
            } else {
                add(u, v);
                add(v, u);
            }
        }
    }

    let tmp_n = tmp_coords.len();
    let mut tmp_adj: Vec<Vec<usize>> = vec![Vec::new(); tmp_n];
    for &(u, v) in raw_edges.keys() {
        tmp_adj[u].push(v);
    }

    let scc = largest_scc(tmp_n, &tmp_adj);
    println!("[osm] Largest SCC: {} nodes (from {} raw)", scc.len(), tmp_n);

    let mut old_to_new = vec![usize::MAX; tmp_n];
    let n = scc.len();
    let mut node_lon = vec![0.0f32; n];
    let mut node_lat = vec![0.0f32; n];
    for (new_id, &old_id) in scc.iter().enumerate() {
        old_to_new[old_id] = new_id;
        node_lon[new_id] = tmp_coords[old_id].0;
        node_lat[new_id] = tmp_coords[old_id].1;
    }

    let mut fwd_lists: Vec<Vec<(u32, f32, f32, u8)>> = vec![Vec::new(); n];
    let mut rev_lists: Vec<Vec<(u32, f32)>> = vec![Vec::new(); n];
    let mut max_eff_speed = 1.0f64;

    for (&(old_u, old_v), &(w, len, rc)) in &raw_edges {
        let u = old_to_new[old_u];
        let v = old_to_new[old_v];
        if u == usize::MAX || v == usize::MAX {
            continue;
        }
        fwd_lists[u].push((v as u32, w, len, rc));
        rev_lists[v].push((u as u32, w));
        let straight = haversine_meters(node_lon[u], node_lat[u], node_lon[v], node_lat[v]);
        let eff = straight / (w as f64);
        if eff > max_eff_speed {
            max_eff_speed = eff;
        }
    }

    let mut fwd_offsets = vec![0u32; n + 1];
    let mut fwd_to = Vec::new();
    let mut fwd_weight = Vec::new();
    let mut fwd_length = Vec::new();
    let mut fwd_road_class = Vec::new();
    for u in 0..n {
        fwd_offsets[u] = fwd_to.len() as u32;
        fwd_lists[u].sort_by_key(|x| x.0);
        for &(v, w, l, rc) in &fwd_lists[u] {
            fwd_to.push(v);
            fwd_weight.push(w);
            fwd_length.push(l);
            fwd_road_class.push(rc);
        }
    }
    fwd_offsets[n] = fwd_to.len() as u32;

    let mut rev_offsets = vec![0u32; n + 1];
    let mut rev_from = Vec::new();
    let mut rev_weight = Vec::new();
    for v in 0..n {
        rev_offsets[v] = rev_from.len() as u32;
        rev_lists[v].sort_by_key(|x| x.0);
        for &(u, w) in &rev_lists[v] {
            rev_from.push(u);
            rev_weight.push(w);
        }
    }
    rev_offsets[n] = rev_from.len() as u32;

    println!("[osm] Directed edges in SCC: {}", fwd_to.len());

    Ok(RawCityGraph {
        node_lon,
        node_lat,
        fwd_offsets,
        fwd_to,
        fwd_weight,
        fwd_length,
        fwd_road_class,
        rev_offsets,
        rev_from,
        rev_weight,
        max_speed_mps: (max_eff_speed * 1.005) as f32,
    })
}
