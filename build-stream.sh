#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p target
swiftc -O -parse-as-library realtime/*.swift -o target/capture
swiftc -O realtime/audio/Receiver.swift -o target/receiver
swiftc -O realtime/audio/Speaker.swift -o target/speaker
