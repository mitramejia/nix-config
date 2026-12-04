{
  inputs,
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
  # Stable nixpkgs lags upstream. Frozen Tack pin: bump with
  # `tack update scmpuff`, then refresh vendorHash.
  scmpuffPinned = pkgs.scmpuff.overrideAttrs (old: {
    inherit (inputs.scmpuff) version;
    src = inputs.scmpuff;

    vendorHash = "sha256-Uu3tZhIoYPq4QWc63Y5cPNa+MZtFklwuZyUc0CJLlXc=";

    nativeCheckInputs =
      (old.nativeCheckInputs or [])
      ++ (with pkgs; [
        coreutils
        fish
        git
        which
        zsh
      ]);

    postPatch =
      (old.postPatch or "")
      + ''
        substituteInPlace internal/cmd/inits/data/status_shortcuts.sh internal/cmd/inits/data/status_shortcuts.fish \
          --replace-fail /usr/bin/env ${pkgs.coreutils}/bin/env
      ''
      + pkgs.lib.optionalString pkgs.stdenv.hostPlatform.isDarwin ''
        # Keep nix-darwin's global zshenv from replacing the test sandbox PATH.
        for testFile in internal/cmd/testdata/script/*.txtar; do
          if grep -q "exec zsh -c" "$testFile"; then
            substituteInPlace "$testFile" \
              --replace-fail "exec zsh -c" "exec zsh -f -c"
          fi
        done
      '';
  });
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
      scmpuffPinned
      act
      actionlint
      # Stable still ships devenv 2.1; use unstable for the 2.4 release.
      unstablePkgs.devenv
      # Stable ships Tack 1.x; fu requires the 2.x pin resolver.
      tack
      just
      docker-compose
      lmstudio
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
