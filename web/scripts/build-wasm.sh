#!/usr/bin/env bash
# Builds the two WebAssembly modules (needs: rustup target add wasm32-unknown-unknown):
# * the solver, to public/wasm/.  With SIMD: the same bits, a river in 2/3 of the time.  Every browser the app is built
#   for has it (docs/14 §27-5).
# * the unpacker of the flop files, as base64 into the app's code: it has to fit the app that reads with it, and a file
#   of its own may be older or newer than that (docs/14 §28).
set -euo pipefail
cd "$(dirname "$0")/../../solver"
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --lib --target wasm32-unknown-unknown
mkdir -p ../web/public/wasm
cp target/wasm32-unknown-unknown/release/tessera_solver.wasm ../web/public/wasm/tessera_solver.wasm
RUSTFLAGS="-C target-feature=+simd128 -C strip=symbols" cargo build --release --lib --target wasm32-unknown-unknown --features unpacker --target-dir target/unpacker
printf '{"wasm":"%s"}\n' "$(base64 -w0 target/unpacker/wasm32-unknown-unknown/release/tessera_solver.wasm)" > ../web/src/lib/postflop/unpacker.wasm.json
ls -l ../web/public/wasm/tessera_solver.wasm ../web/src/lib/postflop/unpacker.wasm.json
