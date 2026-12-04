{config, ...}: {
  # Android Studio's default SDK location on macOS.
  home.sessionVariables.ANDROID_HOME = "${config.home.homeDirectory}/Library/Android/sdk";
}
