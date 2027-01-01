# Isolated Rust -> WebAssembly builder (zero host wasm-pack / rustup needed)
FROM rust:1-slim-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/* \
    && rustup target add wasm32-unknown-unknown

ARG WASM_BINDGEN_VERSION=0.2.132
RUN curl -sSL "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${WASM_BINDGEN_VERSION}/wasm-bindgen-${WASM_BINDGEN_VERSION}-x86_64-unknown-linux-musl.tar.gz" \
    | tar -xz --strip-components=1 -C /usr/local/bin \
    || cargo install --locked wasm-bindgen-cli --version "${WASM_BINDGEN_VERSION}"

WORKDIR /workspace

CMD ["sh", "-c", "cargo build --release --target wasm32-unknown-unknown -p waylens-wasm && mkdir -p web/src/wasm && wasm-bindgen --target web --out-dir web/src/wasm --no-typescript target/wasm32-unknown-unknown/release/waylens_wasm.wasm && ls -lh web/src/wasm/"]
