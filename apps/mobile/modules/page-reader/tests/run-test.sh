#!/bin/sh
# The page reader against a local TLS server, on macOS (no iOS build needed).
# Needs the Xcode command line tools, openssl, Node, the free port 80 and the
# internet (nip.io gives a public name to this Mac).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
servers=
trap 'for server in $servers; do kill "$server" 2>/dev/null; done; rm -rf "$out"' EXIT
swiftc -o "$out/test" "$here/../ios/PublicAddress.swift" "$here/../ios/PageReader.swift" "$here/reader/main.swift"
cd "$out"
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 30 -subj "/CN=Test CA" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr -subj "/CN=pages.example.com" 2>/dev/null
printf 'subjectAltName=DNS:pages.example.com\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' >ext
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile ext -out leaf.pem 2>/dev/null
openssl x509 -in ca.pem -outform der -out ca.der
mkfifo port port2 port3
node "$here/server.cjs" leaf.key leaf.pem >port &
servers=$!
read -r number <port

# A leaf with no issuer in its chain. It names an http address for the issuer.
openssl req -newkey rsa:2048 -nodes -keyout middle.key -out middle.csr -subj "/CN=Test Middle" 2>/dev/null
printf 'basicConstraints=critical,CA:TRUE\nkeyUsage=keyCertSign\n' >middle.ext
openssl x509 -req -in middle.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile middle.ext -outform der -out middle.der 2>/dev/null
openssl x509 -inform der -in middle.der -out middle.pem
node "$here/issuer.cjs" middle.der >port2 &
servers="$servers $!"
read -r ready <port2
printf 'subjectAltName=DNS:pages.example.com\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\nauthorityInfoAccess=caIssuers;URI:http://127.0.0.1.nip.io/%s\n' "$$" >hostile.ext
openssl x509 -req -in leaf.csr -CA middle.pem -CAkey middle.key -CAcreateserial -days 30 -extfile hostile.ext -out hostile.pem 2>/dev/null
openssl x509 -in hostile.pem -outform der -out hostile.der
node "$here/server.cjs" leaf.key hostile.pem >port3 &
servers="$servers $!"
read -r hostile <port3
"$out/test" "$number" ca.der "$hostile" hostile.der
