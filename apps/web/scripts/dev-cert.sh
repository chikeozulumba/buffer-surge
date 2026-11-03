#!/usr/bin/env bash
# Self-signed certificate for https://localhost (Buffer only redirects to
# HTTPS URIs, even in development). Writes apps/web/.certs/{key,cert}.pem.
# Your browser will warn once; accept it, or trust the cert in Keychain
# Access (macOS) to silence the warning.
set -euo pipefail
dir="$(cd "$(dirname "$0")/.." && pwd)/.certs"
mkdir -p "$dir"
openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout "$dir/key.pem" -out "$dir/cert.pem" \
  -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
echo "Wrote $dir/cert.pem and key.pem"
