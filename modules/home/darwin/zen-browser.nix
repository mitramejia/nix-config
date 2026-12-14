{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.programs.zen-browser;
  # Home Manager's apps link is generation-independent. Never register the
  # versioned /nix/store app directly as the user's default browser.
  app = "${config.home.homeDirectory}/${config.targets.darwin.linkApps.directory}/${cfg.package.applicationName}.app";
  bundleId = "app.zen-browser.zen";
  inherit (import ../../variables.nix) browserBundleId;
  lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  defaultHandlers = pkgs.runCommand "zen-default-handlers" {nativeBuildInputs = [pkgs.python3];} ''
    python3 -B -m unittest discover -s ${./zen-browser} -p 'test_*.py' -v
    mkdir -p "$out"
    cp ${./zen-browser/default_handlers.py} "$out/default_handlers.py"
  '';
in {
  assertions = [
    {
      assertion = config.targets.darwin.linkApps.enable;
      message = "Zen's stable application registration requires targets.darwin.linkApps.enable.";
    }
  ];

  # "signed" is already the upstream default; restate it on purpose because the
  # activation script below expects the signed, unmodified beta bundle. Signed
  # mode rejects wrapper-only options (pkcs11Modules, extraPrefs,
  # extraPrefsFiles). Policies are delivered via targets.darwin.defaults
  # (darwinDefaultsId).
  programs.zen-browser.darwin.packageMode = "signed";

  home.packages = [pkgs.duti];

  home.activation.zenDefaultBrowser = lib.hm.dag.entryAfter ["linkGeneration"] ''
    if [ -n "''${DRY_RUN:-}" ]; then
      echo "Would register ${app} and set Zen as the HTTP/HTTPS/HTML/XHTML handler."
    else
      if [ ! -d ${lib.escapeShellArg app} ]; then
        echo "Zen: expected Home Manager application link missing: ${app}" >&2
        exit 1
      fi
      actualId=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' ${lib.escapeShellArg "${app}/Contents/Info.plist"})
      if [ "$actualId" != ${lib.escapeShellArg bundleId} ]; then
        echo "Zen: unexpected application bundle identifier: $actualId" >&2
        exit 1
      fi
      run ${lsregister} -f ${lib.escapeShellArg app}
      # Only claim the default handlers when Zen is the configured browser.
      ${lib.optionalString (browserBundleId == bundleId) ''
      # LaunchServices may reject rewriting an already-selected HTTPS handler.
      run ${pkgs.python3}/bin/python3 ${defaultHandlers}/default_handlers.py \
        ${lib.escapeShellArg bundleId} ${pkgs.duti}/bin/duti
    ''}
    fi
  '';
}
