# Isolated Rust offline city compiler (`waylens-build`)
FROM rust:1-slim-bookworm AS builder

WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --release -p waylens-cli

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY --from=builder /src/target/release/waylens-build /usr/local/bin/waylens-build

ENTRYPOINT ["waylens-build"]
CMD ["--city", "madrid", "--out-dir", "/workspace/data", "--cache-dir", "/workspace/cache"]
