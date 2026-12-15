{
  lib,
  appimageTools,
  source,
}:
# nixpkgs has only the Multica CLI, so package the upstream Linux AppImage.
# `source` is a Tack pin that follows the newest GitHub release tag.
let
  version = source.version;
  # Upstream ships a .desktop entry and icons inside the AppImage.
  extracted = appimageTools.extract {
    pname = "multica-desktop";
    inherit version;
    src = source.outPath;
  };
in
  appimageTools.wrapType2 {
    pname = "multica-desktop";
    inherit version;
    src = source.outPath;

    extraInstallCommands = ''
      install -Dm644 ${extracted}/multica-desktop.desktop -t $out/share/applications
      substituteInPlace $out/share/applications/multica-desktop.desktop --replace-fail 'Exec=AppRun' 'Exec=multica-desktop'
      mkdir -p $out/share
      cp -r ${extracted}/usr/share/icons $out/share/
    '';

    meta = {
      description = "Multica desktop app for coding agents";
      homepage = "https://multica.ai";
      # Apache-2.0 "subject to the additional conditions in Part I"
      # (resources/LICENSE), and the bundled resources/packages/ee files carry a
      # separate proprietary EE license. Not plain asl20; mark unfree.
      license = lib.licenses.unfree;
      sourceProvenance = [lib.sourceTypes.binaryNativeCode];
      mainProgram = "multica-desktop";
      platforms = ["x86_64-linux"];
    };
  }
