{
  hyprlandPkgs,
  pkgs,
  ...
}: let
  inherit (import ../../variables.nix) browserDesktopFile mimeDefaultApplications;
  defaultAssociations = mimeTypes: desktopFile:
    builtins.listToAttrs (
      map (mimeType: {
        name = mimeType;
        value = desktopFile;
      })
      mimeTypes
    );

  browserMimeTypes = [
    "application/xhtml+xml"
    "text/html"
    "x-scheme-handler/http"
    "x-scheme-handler/https"
  ];

  imvDesktopFile = "imv.desktop";
  imvMimeTypes = [
    "image/png"
    "image/jpeg"
    "image/jpg"
    "image/gif"
    "image/bmp"
    "image/webp"
    "image/tiff"
    "image/x-xcf"
    "image/x-portable-pixmap"
    "image/x-xbitmap"
  ];

  slackDesktopFile = "slack.desktop";
  slackMimeTypes = ["x-scheme-handler/slack"];

  fileManagerDesktopFile = "org.gnome.Nautilus.desktop";
  fileManagerMimeTypes = ["inode/directory"];
in {
  xdg = {
    desktopEntries.imv = {
      name = "Image Viewer";
      exec = "${pkgs.imv}/bin/imv %F";
      icon = "imv";
      terminal = false;
      categories = [
        "Graphics"
        "Viewer"
      ];
      mimeType = imvMimeTypes;
    };

    userDirs = {
      enable = true;
      createDirectories = true;
      # 26.05 HM flipped this default true -> false; keep exporting XDG_*_DIR env vars.
      setSessionVariables = true;
    };
    enable = true;
    mime.enable = true;
    mimeApps = {
      enable = true;
      defaultApplications =
        (defaultAssociations imvMimeTypes imvDesktopFile)
        // (defaultAssociations browserMimeTypes browserDesktopFile)
        // (defaultAssociations slackMimeTypes slackDesktopFile)
        // (defaultAssociations fileManagerMimeTypes fileManagerDesktopFile)
        // mimeDefaultApplications;
    };
    portal = {
      enable = true;
      extraPortals = [
        pkgs.xdg-desktop-portal-gtk
      ];
      config.common.default = [
        "hyprland"
        "gtk"
      ];
      # Portal discovery must use the same 0.56 package as the compositor.
      configPackages = [hyprlandPkgs.hyprland];
    };
  };
}
