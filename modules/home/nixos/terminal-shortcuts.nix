{...}: {
  programs.kitty.keybindings = {
    "super+c" = "copy_to_clipboard";
    "super+v" = "paste_from_clipboard";
    "super+x" = "send_key ctrl+x";
  };
  programs.ghostty.settings.keybind = [
    "super+c=copy_to_clipboard"
    "super+v=paste_from_clipboard"
    "super+x=text:\\x18"
  ];
}
