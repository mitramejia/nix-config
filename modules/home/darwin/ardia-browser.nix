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
  home.activation.ardiaDefaultBrowser = lib.hm.dag.entryAfter ["writeBoundary"] ''
    if [ -n "''${DRY_RUN:-}" ]; then
      echo "Would set Ardia (${browserBundleId}) as the HTTP/HTTPS/HTML/XHTML handler."
    elif [ ! -d ${lib.escapeShellArg app} ]; then
      echo "Ardia: ${app} is missing; the ardia cask must be installed first." >&2
      exit 1
    else
      actualId=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' ${lib.escapeShellArg "${app}/Contents/Info.plist"})
      if [ "$actualId" != ${lib.escapeShellArg browserBundleId} ]; then
        echo "Ardia: unexpected application bundle identifier: $actualId" >&2
        exit 1
      fi
      ${lib.concatMapStringsSep "\n      " (h: "run ${duti} -s ${lib.escapeShellArg browserBundleId} ${lib.escapeShellArg h} all") handlers}
    fi
  '';
}
