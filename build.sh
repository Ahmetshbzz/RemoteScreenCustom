#!/bin/sh
set -eu
cd "$(dirname "$0")"
./build-stream.sh
npm --prefix realtime ci --include=dev
npm --prefix realtime run build
cargo build --locked --release
