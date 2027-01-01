//! Geodesic distance and normalized Web Mercator [0, 1] projection helpers.

use std::f64::consts::PI;

pub fn lon_to_mercator_x(lon: f32) -> f32 {
    ((lon as f64 + 180.0) / 360.0) as f32
}

pub fn lat_to_mercator_y(lat: f32) -> f32 {
    let sin = ((lat as f64) * PI / 180.0).sin();
    let y = 0.5 - (0.25 * ((1.0 + sin) / (1.0 - sin)).ln()) / PI;
    y.clamp(0.0, 1.0) as f32
}

#[inline]
pub fn haversine_meters(lon1: f32, lat1: f32, lon2: f32, lat2: f32) -> f64 {
    const R: f64 = 6_371_000.0;
    let to_rad = PI / 180.0;
    let d_lat = (lat2 as f64 - lat1 as f64) * to_rad;
    let d_lon = (lon2 as f64 - lon1 as f64) * to_rad;
    let p1 = (lat1 as f64) * to_rad;
    let p2 = (lat2 as f64) * to_rad;
    let sd_lat = (d_lat * 0.5).sin();
    let sd_lon = (d_lon * 0.5).sin();
    let a = sd_lat * sd_lat + p1.cos() * p2.cos() * sd_lon * sd_lon;
    2.0 * R * a.sqrt().min(1.0).asin()
}
