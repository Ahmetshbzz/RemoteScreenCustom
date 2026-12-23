#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p target
swiftc -O -parse-as-library realtime/*.swift -o target/capture
