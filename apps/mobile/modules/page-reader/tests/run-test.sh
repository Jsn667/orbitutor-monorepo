#!/bin/sh
# The page reader against a local TLS server, on macOS (no iOS build needed).
# Needs the Xcode command line tools, openssl and Node.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
server=
trap '[ -z "$server" ] || kill "$server" 2>/dev/null; rm -rf "$out"' EXIT
swiftc -o "$out/test" "$here/../ios/PublicAddress.swift" "$here/../ios/PageReader.swift" "$here/reader/main.swift"
cd "$out"
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 30 -subj "/CN=Test CA" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr -subj "/CN=pages.example.com" 2>/dev/null
printf 'subjectAltName=DNS:pages.example.com\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' >ext
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile ext -out leaf.pem 2>/dev/null
openssl x509 -in ca.pem -outform der -out ca.der
mkfifo port
node "$here/server.cjs" leaf.key leaf.pem >port &
server=$!
read -r number <port
"$out/test" "$number" ca.der
