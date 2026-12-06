{
  description = "OrbiTutor monorepo: desktop (Next.js + Electron), mobile (Expo) and website (Next.js on Cloudflare)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { nixpkgs, flake-utils, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs { inherit system; };
        inherit (pkgs) lib stdenv;
      in
      {
        # Dev shell only: npm installs the JS dependencies (npm ci at the root).
        # Xcode and the Android SDK stay system installs; Nix cannot provide Xcode.
        devShells.default = pkgs.mkShellNoCC {
          packages = with pkgs; [
            nodejs_26
            watchman
            jdk17
            git-filter-repo
            wrangler
            jq
          ] ++ lib.optionals stdenv.isDarwin [
            cocoapods
            maestro
          ];

          shellHook = ''
            export NEXT_TELEMETRY_DISABLED=1
            export PATH="$PWD/node_modules/.bin:$PATH"
            ${lib.optionalString stdenv.isDarwin ''
              if ! xcode-select -p >/dev/null 2>&1; then
                echo "warning: Xcode is not set up (xcode-select -p failed); iOS builds and the desktop icon build need it." >&2
              fi
            ''}
          '';
        };
      });
}
