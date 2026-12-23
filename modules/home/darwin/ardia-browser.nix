{
  lib,
  pkgs,
  ...
}: let
  inherit (import ../../variables.nix) browserBundleId;
  # Installed by the ardia Homebrew cask (modules/darwin/casks.nix), not by Nix.
  app = "/Applications/Ardia.app";
  duti = "${pkgs.duti}/bin/duti";
  handlers = ["http" "https" "public.html" "public.xhtml"];
in {
  # Only claim the handlers while Ardia is the configured default browser.
  home.activation.ardiaDefaultBrowser = lib.mkIf (browserBundleId == "com.ardia.browser") (lib.hm.dag.entryAfter ["writeBoundary"] ''
    if [ -n "''${DRY_RUN:-}" ]; then
      echo "Would set Ardia (${browserBundleId}) as the HTTP/HTTPS/HTML/XHTML handler."
    elif [ ! -d ${lib.escapeShellArg app} ]; then
      echo "Ardia: ${app} is missing; skipping default-browser setup." >&2
    else
      actualId=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' ${lib.escapeShellArg "${app}/Contents/Info.plist"})
      if [ "$actualId" != ${lib.escapeShellArg browserBundleId} ]; then
        echo "Ardia: unexpected bundle identifier $actualId; skipping default-browser setup." >&2
      else
        ${lib.concatMapStringsSep "\n        " (h: "run ${duti} -s ${lib.escapeShellArg browserBundleId} ${lib.escapeShellArg h} all || echo ${lib.escapeShellArg "Ardia: could not set ${h}; confirm in System Settings > Desktop & Dock."} >&2") handlers}
      fi
    fi
  '');
}
