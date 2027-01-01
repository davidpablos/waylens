//! Waylens Core — shared road-graph format, ALT/CH precomputation, and 5 exact routing engines.
//! Compiles natively (for `waylens-cli` and `cargo test`) and to `wasm32-unknown-unknown` (for the browser).

pub mod alt;
pub mod ch;
pub mod format;
pub mod geo;
pub mod routing;

pub use format::{WaylensGraph, XrayGeometry};
pub use routing::{Algorithm, RouteResult, RoutingScratch};
