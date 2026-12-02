{
  lib,
  appimageTools,
  source,
}:
# Neither pinned nixpkgs set provides xtool yet; use the upstream Linux release.
# `source` is a Tack pin that follows the newest stable release tag.
appimageTools.wrapType2 {
  pname = "xtool";
  inherit (source) version;
  src = source.outPath;

  meta = {
    description = "Cross-platform Xcode replacement";
    homepage = "https://xtool.sh";
    license = lib.licenses.mit;
    mainProgram = "xtool";
    platforms = ["x86_64-linux"];
  };
}
