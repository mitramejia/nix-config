{
  pkgs,
  keyFile,
  # The order check (--permutation-average); see README.md.
  orderCheck ? false,
}:
# Start wrapper shared by the systemd user service and the launchd agent. The
# bearer key the adapter requires is minted here on first start, so it lives
# only in the user's state directory: never in this repository, never in the
# Nix store, and never in a rendered unit.
let
  inherit (pkgs) lib;
  # The one classifier-name setting, shared with the router's config.ts and acceptance.mjs.
  classifier = (builtins.fromJSON (builtins.readFile ../opencode/model-router/classifier.json)).classifier;
  # Reviewed snapshots, each pinned by revision and content hash. d3.1-nano is the
  # default (classifier.json, MIT-182); d3-lite stays selectable as the way back.
  snapshots = {
    "vllm-sr/d3-lite" = import ./snapshot.nix {inherit pkgs;};
    "vllm-sr/d3.1-nano" = import ./snapshot-d31-nano.nix {inherit pkgs;};
  };
  snapshot = snapshots.${classifier} or (throw "no reviewed snapshot for classifier ${classifier}");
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
        --snapshot ${snapshot} --model ${lib.escapeShellArg classifier} --api-key-file "$key"${lib.optionalString orderCheck " --permutation-average"} "$@"
    '';
  }
