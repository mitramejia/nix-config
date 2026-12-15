{
  lib,
  pkgs,
  unstablePkgs,
  ...
}: let
  # Tack uses GITHUB_TOKEN/GH_TOKEN to avoid anonymous GitHub rate limits.
  # Borrow gh's keyring token per run; no secret is written to the store.
  tack = let
    unwrapped = unstablePkgs.tack;
  in
    pkgs.symlinkJoin {
      name = "tack-${unwrapped.version}";
      inherit (unwrapped) version meta;
      paths = [unwrapped];
      passthru = {inherit unwrapped;};
      postBuild = ''
        rm "$out/bin/tack"
        cat > "$out/bin/tack" <<'WRAPPER'
        #!${pkgs.runtimeShell}
        if [ -z "''${GITHUB_TOKEN:-}''${GH_TOKEN:-}" ] && command -v gh >/dev/null 2>&1; then
          token=$(gh auth token 2>/dev/null) && [ -n "$token" ] && export GH_TOKEN="$token"
          unset token
        fi
        exec ${lib.getExe unwrapped} "$@"
        WRAPPER
        chmod +x "$out/bin/tack"
      '';
    };
in {
  home.packages = with pkgs;
    [
      cargo
      rustc
      ruby
      jdk17
      jq
      glab
      nodejs
      # Follow recent Multica CLI releases from unstable.
      unstablePkgs.multica-cli
      uv
      # Stable 2.34 lacks Agent Toolkit (introduced in 2.35).
      unstablePkgs.awscli2

      # Stable Claude Code lags unstable on both hosts.
      unstablePkgs.claude-code
      alejandra
      statix
      lazydocker
      scmpuff
      act
      actionlint
      # Stable still ships devenv 2.1; use unstable for the 2.4 release.
      unstablePkgs.devenv
      # Stable ships Tack 1.x; fu requires the 2.x pin resolver.
      tack
      just
      docker-compose
      detekt
      gradle
      just-lsp
      kotlin
      kotlin-language-server
      ktlint
      # xtool on Linux requires Swift 6.4; stable still provides Swift 5.10.
      (
        if stdenv.hostPlatform.isLinux
        then unstablePkgs.swift
        else swift
      )
      swift-format
      swiftlint
      watchman

      doppler
    ]
    # Linux Swift already includes its matching sourcekit-lsp.
    ++ lib.optionals stdenv.hostPlatform.isDarwin [sourcekit-lsp];
}
