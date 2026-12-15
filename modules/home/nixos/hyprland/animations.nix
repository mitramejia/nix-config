_: let
  curve = name: p1: p2: {
    _args = [
      name
      {
        type = "bezier";
        points = [p1 p2];
      }
    ];
  };
  anim = leaf: speed: bezier: extra:
    {
      inherit leaf speed bezier;
      enabled = true;
    }
    // extra;
in {
  # Motion budget: enter fast with a strong ease-out so the UI feels responsive,
  # exit faster than enter, and keep everything well under ~300ms. Hyprland
  # speed units are 100ms, so speed 3 is roughly 300ms.
  wayland.windowManager.hyprland.settings = {
    config.animations.enabled = true;
    curve = [
      (curve "easeOutQuint" [0.23 1] [0.32 1])
      (curve "easeInOutCubic" [0.65 0.05] [0.36 1])
      (curve "linear" [0 0] [1 1])
    ];
    animation = [
      (anim "windowsIn" 3 "easeOutQuint" {style = "popin 90%";})
      (anim "windowsOut" 2 "easeOutQuint" {style = "popin 90%";})
      (anim "windowsMove" 3 "easeOutQuint" {})
      (anim "fadeIn" 2 "easeOutQuint" {})
      (anim "fadeOut" 2 "easeOutQuint" {})
      (anim "borderangle" 1 "linear" {})
      (anim "workspaces" 3 "easeOutQuint" {style = "slide";})
      (anim "specialWorkspace" 3 "easeOutQuint" {style = "slidevert";})
    ];

    # Noctalia animates its own surfaces; Hyprland's layer animations stack on
    # top and cause tearing when a panel reopens mid-close.
    layer_rule = [
      {
        name = "noctalia-no-anim";
        match.namespace = "^noctalia-(bar-.+|notification|dock|panel|attached-panel|osd|window-switcher)$";
        no_anim = true;
      }
    ];
  };
}
