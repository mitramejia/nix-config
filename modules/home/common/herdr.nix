{
  inputs,
  lib,
  pkgs,
  unstablePkgs,
  ...
}: let
  # Herdr is unavailable in stable nixpkgs.
  herdrPackage = unstablePkgs.herdr;
  linkHerdrPlugin = pkgs.writeShellApplication {
    name = "link-herdr-plugin";
    runtimeInputs = [pkgs.coreutils pkgs.jq];
    text = builtins.readFile ./scripts/link-herdr-plugin;
  };
  hdl = pkgs.writeShellApplication {
    name = "hdl";
    runtimeInputs = [
      herdrPackage
      pkgs.coreutils
      pkgs.jq
    ];
    text = builtins.readFile ./scripts/hdl;
  };
  vimHerdrNavigation = inputs.vim-herdr-navigation;
  # Frozen Tack pin: bump with `tack update herdr-auto-title`, then vendorHash.
  autoTitle = pkgs.buildGoModule {
    pname = "herdr-auto-title";
    inherit (inputs.herdr-auto-title) version;
    src = inputs.herdr-auto-title;
    vendorHash = "sha256-UfIpYaA2eIRl29fhi7ESEoHEsyiXmEZ4MO78T0Q6OCs=";
    subPackages = ["cmd/herdr-auto-title"];
    # `plugin link` only registers the manifest (unlike `plugin install`,
    # it neither builds nor starts it). Keep its relative commands usable.
    postInstall = ''
      mkdir -p "$out/share/herdr-auto-title"
      cp herdr-plugin.toml "$out/share/herdr-auto-title/"
      ln -s "$out/bin/herdr-auto-title" "$out/share/herdr-auto-title/herdr-auto-title"
    '';
  };
in {
  imports = [./herdr-app];

  programs.herdr = {
    enable = true;
    # Herdr writes UI preferences back to config.toml; merge declared
    # settings into the writable file instead of linking it read-only.
    mutableSettings = true;

    package = herdrPackage;

    settings = {
      onboarding = false;

      terminal = {
        default_shell = "${pkgs.zsh}/bin/zsh";
        shell_mode = "auto";
        new_cwd = "follow";
      };

      theme = {
        name = "catppuccin";
        auto_switch = true;
        dark_name = "catppuccin";
        light_name = "catppuccin-latte";
        # Vivid per-mode accent so the focused pane border stands out; a shared
        # custom.accent would apply Mocha's pale mauve to the light theme too.
        custom.dark.accent = "#cba6f7"; # Catppuccin Mocha mauve
        custom.light.accent = "#8839ef"; # Catppuccin Latte mauve
      };

      ui = {
        mouse_capture = true;
        copy_on_select = true;
        confirm_close = false;
        prompt_new_tab_name = false;
        pane_borders = "always";
        pane_outer_borders = true;
        pane_scrollbars = false;
        pane_gaps = true;
        hide_tab_bar_when_single_tab = false;
        tab_bar_position = "bottom";
        tab_bar_right = [{type = "zoom";}];
        status_indicators = "symbols";
        agent_panel_sort = "priority";
        sidebar_start_collapsed = true;
        sidebar_collapsed_mode = "compact";
      };

      keys = {
        prefix = "ctrl+space";
        workspace_picker = "prefix+s";
        goto = "prefix+tab";
        settings = "prefix+,";
        detach = "prefix+d";
        new_tab = "prefix+c";
        split_horizontal = "prefix+minus";
        split_vertical = "prefix+|";
        focus_pane_left = "prefix+h";
        focus_pane_down = "prefix+j";
        focus_pane_up = "prefix+k";
        focus_pane_right = "prefix+l";
        focus_agent = "prefix+alt+1..9";
        last_pane = "prefix+backtick";
        copy_mode = "prefix+[";
        reload_config = "prefix+shift+r";
        resize_mode = "prefix+r";
        command = [
          {
            key = "prefix+t";
            type = "popup";
            command = "exec ${pkgs.zsh}/bin/zsh -i";
            description = "Open a scratch terminal";
            width = "80%";
            height = "80%";
          }
          {
            key = "ctrl+h";
            type = "plugin_action";
            command = "vim-herdr-navigation.left";
            description = "Navigate left across Vim and Herdr panes";
          }
          {
            key = "ctrl+j";
            type = "plugin_action";
            command = "vim-herdr-navigation.down";
            description = "Navigate down across Vim and Herdr panes";
          }
          {
            key = "ctrl+k";
            type = "plugin_action";
            command = "vim-herdr-navigation.up";
            description = "Navigate up across Vim and Herdr panes";
          }
          {
            key = "ctrl+l";
            type = "plugin_action";
            command = "vim-herdr-navigation.right";
            description = "Navigate right across Vim and Herdr panes";
          }
        ];
      };

      # Herdr limits scrollback by bytes. Retain 100 MB of history
      # without reserving memory up front.
      advanced.scrollback_limit_bytes = 100 * 1000 * 1000;

      session.resume_agents_on_restore = true;
    };
  };

  home.packages = [
    # The desktop app is not available in the stable package set yet.
    unstablePkgs.herdr-desktop
    hdl
    pkgs.jq
    autoTitle
    # Herdr's Claude hook scripts invoke python3 at agent runtime.
    pkgs.python3
  ];
  home.sessionVariables.HERDR_NAV_PASSTHROUGH_RE = "^(lazygit)$";

  home.activation.linkVimHerdrNavigation = lib.hm.dag.entryAfter ["writeBoundary"] ''
    run ${lib.getExe linkHerdrPlugin} ${lib.getExe herdrPackage} ${vimHerdrNavigation}
  '';

  home.activation.linkHerdrAutoTitle = lib.hm.dag.entryAfter ["writeBoundary"] ''
    # Do not invoke restart here: first startup renames even existing panes.
    run ${lib.getExe linkHerdrPlugin} ${lib.getExe herdrPackage} ${autoTitle}/share/herdr-auto-title
  '';

  # Use upstream's idempotent merger rather than owning this mutable file:
  # it retains other Claude hooks.
  home.activation.installHerdrAgentIntegrations = lib.hm.dag.entryAfter ["writeBoundary"] ''
    run mkdir -p "$HOME/.claude"
    run ${pkgs.coreutils}/bin/env PATH=${lib.makeBinPath [herdrPackage pkgs.coreutils pkgs.python3]}:$PATH \
      ${lib.getExe herdrPackage} integration install claude
  '';

  programs.nixvim.extraConfigLuaPost = ''
    vim.api.nvim_create_autocmd("VimEnter", {
      once = true,
      callback = function()
        dofile("${vimHerdrNavigation}/editor/nvim.lua")
      end,
    })
  '';
}
