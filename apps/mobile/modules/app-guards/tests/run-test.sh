#!/bin/sh
# The guards of the app on macOS (no iOS build needed): the URL cache and the
# network of a page. Needs the Xcode command line tools, openssl, Node, a
# desktop session and the internet (the name service nip.io). It takes about
# 6 minutes.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
server=
trap '[ -z "$server" ] || kill "$server" 2>/dev/null; rm -rf "$out"' EXIT
swiftc -o "$out/test" "$here/../ios/NetworkCache.swift" "$here/../ios/PageNetwork.swift" "$here/guards/main.swift"
cd "$out"
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 30 -subj "/CN=localhost" 2>/dev/null
mkdir cache
mkfifo port
node "$here/server.cjs" key.pem cert.pem >port &
server=$!
read -r number ports <port
mkdir pages
NODE_PATH="$here/../../../../../node_modules" node "$here/pages.cjs" "$out/pages" $ports
"$out/test" "$number" "$out/cache" "$out/pages"
