{pkgs, ...}: let
  # nixpkgs' opencode-nvim tracks the v1 tag; OpenCode v2 needs the main branch.
  opencode-nvim = pkgs.vimUtils.buildVimPlugin {
    pname = "opencode-nvim";
    version = "unstable-2026-08-31";
    src = pkgs.fetchFromGitHub {
      owner = "nickjvandyke";
      repo = "opencode.nvim";
      rev = "4851ae503585dc5142ad66a98e8952a74e1f7b3a";
      hash = "sha256-Qhn8hGQ/S6SCV0GxsrS8nAPSq0ndwMNaEYhOw0Mv/Pc=";
    };
  };
in {
  programs.nixvim = {
    extraPlugins = [opencode-nvim];

    extraConfigLua = ''
      vim.g.opencode_opts = {}

      vim.keymap.set({ "n", "x" }, "<leader>oa", function() require("opencode").ask("@this: ") end, { desc = "Ask OpenCode…" })
      vim.keymap.set({ "n", "x" }, "<leader>os", function() require("opencode").select() end, { desc = "Select OpenCode…" })
      vim.keymap.set({ "n", "x" }, "go", function() return require("opencode").operator("@this") end, { desc = "Send range to OpenCode", expr = true })
      vim.keymap.set({ "n" }, "goo", function() return require("opencode").operator("@this") .. "_" end, { desc = "Send line to OpenCode", expr = true })
    '';
  };
}
