{
  ardiaPackage,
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

  # The OpenURI portal ignores the default handler for local files and shows an
  # "Open With" dialog whenever several apps claim the type. Leave Ardia as the
  # only HTML candidate so local pages open directly from any program.
  htmlMimeTypes = [
    "application/xhtml+xml"
    "text/html"
  ];
  otherBrowserDesktopFiles = builtins.filter (file: file != browserDesktopFile) [
    "chromium-browser.desktop"
    "ardia.desktop"
    "zen-beta.desktop"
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

  # Obsidian's packaged entry does not claim Markdown, so this override adds it
  # and makes Obsidian the default for Markdown files.
  obsidianDesktopFile = "md.obsidian.Obsidian.desktop";
  markdownMimeTypes = [
    "text/markdown"
    "text/x-r-markdown"
  ];

  slackDesktopFile = "slack.desktop";
  slackMimeTypes = ["x-scheme-handler/slack"];

  fileManagerDesktopFile = "org.gnome.Nautilus.desktop";
  fileManagerMimeTypes = ["inode/directory"];

  # Clicking a link should switch to the browser, the way macOS does.
  #
  # Ardia hands the URL to its already-running instance and exits without
  # asking the compositor to raise that window, and it never sends an
  # xdg-activation request, so Hyprland's misc:focus_on_activate (and the
  # matching window rule) never fire. Opening the link and focusing the window
  # is the only lever left.
  browserWindowClass = "ardia";
  ardiaOpen = pkgs.writeShellApplication {
    name = "ardia-open";
    runtimeInputs = [hyprlandPkgs.hyprland pkgs.jq];
    # Call the browser by store path: the `ardia` on PATH is the self-updating
    # agent CLI, which rejects a bare URL.
    text = ''
      ardia=${ardiaPackage}/bin/ardia

      browser_is_running() {
        hyprctl clients -j | jq -e 'any(.[]; .class == "${browserWindowClass}")' >/dev/null
      }

      # A cold start needs no help: Hyprland focuses the window Ardia maps.
      if ! browser_is_running; then
        exec "$ardia" "$@"
      fi

      "$ardia" "$@"
      hyprctl dispatch 'hl.dsp.focus({ window = "class:^(${browserWindowClass})$" })' >/dev/null
    '';
  };
in {
  xdg = {
    # Home Manager writes this over the package's own entry (same file name), so
    # the browserDesktopFile MIME defaults below keep resolving. Only Exec
    # differs from upstream.
    desktopEntries.ardia = {
      name = "Ardia";
      exec = "${ardiaOpen}/bin/ardia-open %U";
      icon = "ardia";
      terminal = false;
      categories = [
        "Network"
        "WebBrowser"
      ];
      mimeType = browserMimeTypes;
      # Ties the launched process to its window for docks and taskbars.
      settings.StartupWMClass = browserWindowClass;
    };

    desktopEntries."md.obsidian.Obsidian" = {
      name = "Obsidian";
      exec = "obsidian %U";
      terminal = false;
      categories = [
        "Office"
        "TextEditor"
      ];
      mimeType = markdownMimeTypes;
    };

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
        // (defaultAssociations markdownMimeTypes obsidianDesktopFile)
        // mimeDefaultApplications;
      associations.removed = defaultAssociations htmlMimeTypes otherBrowserDesktopFiles;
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
