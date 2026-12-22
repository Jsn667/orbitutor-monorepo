#!/bin/sh
# The native sign-in parts, on macOS (the iOS build is not needed).
# Needs the Xcode command line tools and Node.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
swiftc -o "$out/test" "$here/../ios/LoopbackServer.swift" "$here/../ios/RS256.swift" "$here/server/main.swift"
# shellcheck disable=SC2046
"$out/test" $(node -e '
const c = require("crypto");
const { publicKey, privateKey } = c.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
const b64 = (v) => Buffer.from(v, "base64url").toString("base64");
console.log(c.sign("RSA-SHA256", Buffer.from("header.payload"), privateKey).toString("base64"), b64(jwk.n), b64(jwk.e));
')
