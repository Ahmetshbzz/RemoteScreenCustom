#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p target
# Aşama teşhisi yalnız kullanıcı Tık gecikmesini ölç komutuyla etkinleşir.
swiftc -O -parse-as-library -D CAPTURE_LATENCY_TRACE realtime/*.swift -o target/capture
swiftc -O realtime/audio/Receiver.swift -o target/receiver
swiftc -O realtime/audio/Speaker.swift -o target/speaker
