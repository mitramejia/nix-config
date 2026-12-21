{config, ...}: let
  inherit (import ../../../variables.nix) keyboardLayout;
in {
  wayland.windowManager.hyprland.settings = {
    # The Lua backend needs a local variable for composed bind strings.
    mod._var = "SUPER";

    # Home Manager renders this Nix attrset as hl.config({ ... }).
    config = {
      xwayland.force_zero_scaling = true;

      misc = {
        focus_on_activate = true;
        force_default_wallpaper = 0;
        initial_workspace_tracking = 0;
        key_press_enables_dpms = false;
        disable_hyprland_logo = true;
        disable_splash_rendering = true;
        enable_swallow = false;
      };

      # Hyprland 0.57 moved layers_hog_keyboard_focus from misc -> layers.
      layers.layers_hog_keyboard_focus = true;

      # Hyprland 0.55 moved vfr from misc -> debug.
      debug.vfr = false;
      dwindle.preserve_split = true;

      input = {
        kb_layout = keyboardLayout;
        # Lua accepts one keyboard-options value; comma-separating preserves
        # both previous options.
        kb_options = "grp:alt_caps_toggle,caps:super";
        follow_mouse = 1;
        float_switch_override_focus = 2;
        scroll_factor = 2;
        touchpad = {
          natural_scroll = true;
          disable_while_typing = true;
          scroll_factor = 0.8;
        };
        sensitivity = 0.8;
        accel_profile = "flat";
      };

      general = {
        layout = "dwindle";
        gaps_in = 6;
        gaps_out = 10;
        border_size = 0;
        resize_on_border = true;
      };

      decoration = {
        rounding = 12;
        rounding_power = 2;
        active_opacity = 0.99;
        inactive_opacity = 0.97;
        fullscreen_opacity = 1.0;
        blur = {
          enabled = true;
          size = 7;
          passes = 3;
          vibrancy = 0.1696;
          ignore_opacity = true;
          new_optimizations = true;
        };
        # Focus cue: an accent-tinted glow on the focused window only.
        # color_inactive must stay set: unset, it falls back to color and every
        # window glows alike.
        glow = {
          enabled = true;
          range = 10;
          render_power = 3;
          color = "rgba(${config.lib.stylix.colors.base0E}40)";
          color_inactive = "rgba(00000000)";
        };
        shadow = {
          enabled = true;
          range = 14;
          render_power = 3;
          color = "rgba(1a1a1a8c)";
          color_inactive = "rgba(1a1a1a40)";
        };
      };

      cursor = {
        sync_gsettings_theme = true;
        no_hardware_cursors = 2;
        enable_hyprcursor = false;
        warp_on_change_workspace = 2;
        no_warps = true;
      };

      render.direct_scanout = 0;

      master = {
        new_status = "master";
        new_on_top = 1;
        mfact = 0.5;
      };

      binds.allow_workspace_cycles = true;
    };
  };
}
