#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ ! -x target/release/remote-screen ] || [ ! -x target/capture ] || [ ! -x target/receiver ] || [ ! -x target/speaker ]; then
    ./build.sh
fi
if [ -z "${RS_ORIGIN:-}" ]; then
    echo "Yerel panel • http://127.0.0.1:${RS_PORT:-8790}"
fi
exec ./target/release/remote-screen
