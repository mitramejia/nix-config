# OpenCode 2.5.0 replaced its `node_modules` passthru -- an installed workspace
# tree -- with `bunDeps`, a `bun pm fetch` cache tarball that the package now
# unpacks and installs during its own configurePhase. The plugin checks need a
# real tree so Bun resolves `effect` and `typescript` from
# `packages/plugin/node_modules` exactly as the upstream plugin package does, so
# reinstall the workspace here from that same cache and lockfile.
#
# Remove this once nixpkgs exposes an installed tree again and use that passthru
# directly; nothing here is a local patch of upstream behaviour.
{
  pkgs,
  unstablePkgs,
  upstreamPackage,
}:
pkgs.stdenv.mkDerivation {
  pname = "opencode-plugin-node-modules";
  inherit (upstreamPackage) version src;

  nativeBuildInputs = [unstablePkgs.bun unstablePkgs.zstd];

  dontConfigure = true;

  # Install the whole workspace rather than upstream's `--filter` set: the
  # filters only cover the packages the binary needs, and `packages/plugin` is
  # not among them. Every version still comes from the pinned `bun.lock` and the
  # pinned cache, so the plugin resolves the same dependencies the binary does.
  buildPhase = ''
    runHook preBuild

    export HOME=$(mktemp -d)
    export BUN_INSTALL_CACHE_DIR=$(mktemp -d)
    tar --zstd --no-same-owner \
      -xf ${upstreamPackage.bunDeps}/bun-cache.tar.zst \
      -C "$BUN_INSTALL_CACHE_DIR"

    bun install \
      --offline \
      --frozen-lockfile \
      --ignore-scripts \
      --no-progress

    runHook postBuild
  '';

  # Lay the trees out at their workspace paths, the layout the old passthru had
  # and the plugin checks still expect. `-prune` keeps nested node_modules from
  # being copied once per ancestor.
  installPhase = ''
    runHook preInstall

    mkdir -p $out
    find . -type d -name node_modules -prune -exec cp -R --parents {} $out \;
    test -d $out/packages/plugin/node_modules

    runHook postInstall
  '';
}
