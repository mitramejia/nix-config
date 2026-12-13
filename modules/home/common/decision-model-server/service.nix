{
  pkgs,
  keyFile,
}:
# Start wrapper shared by the systemd user service and the launchd agent. The
# bearer key the adapter requires is minted here on first start, so it lives
# only in the user's state directory: never in this repository, never in the
# Nix store, and never in a rendered unit.
let
  inherit (pkgs) lib;
  # Reviewed vllm-sr/d3-lite snapshot, pinned by revision and content hash.
  snapshot = import ./snapshot.nix {inherit pkgs;};
  python = import ./python.nix {inherit pkgs;};
in
  pkgs.writeShellApplication {
    name = "decision-model-server-start";
    runtimeInputs = [pkgs.coreutils];
    text = ''
      key=${lib.escapeShellArg keyFile}
      mkdir -p "$(dirname "$key")"
      if [ ! -s "$key" ]; then
        # 256 bits of kernel randomness, created 0600 and moved into place so a
        # reader never sees a partial or world-readable file.
        tmp="$(umask 077 && mktemp "$key.XXXXXX")"
        od -vAn -N32 -tx1 /dev/urandom | tr -d ' \n' >"$tmp"
        mv "$tmp" "$key"
      fi
      chmod 600 "$key"

      exec ${python}/bin/python ${./.}/launcher.py \
        --snapshot ${snapshot} --api-key-file "$key" "$@"
    '';
  }
