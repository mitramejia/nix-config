{...}: {
  # Chromium reads these managed policies from /etc/chromium/policies. Each
  # entry installs a site as a PWA with its own window and desktop shortcut.
  programs.chromium = {
    enable = true;
    extraOpts.WebAppInstallForceList = [
      {
        url = "https://readwise.io/dailyreview";
        default_launch_container = "window";
        create_desktop_shortcut = true;
        fallback_app_name = "Readwise Daily Review";
      }
      {
        url = "https://read.readwise.io/";
        default_launch_container = "window";
        create_desktop_shortcut = true;
        fallback_app_name = "Readwise Reader";
      }
    ];
  };
}
