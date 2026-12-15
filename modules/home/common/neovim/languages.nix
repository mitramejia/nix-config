{
  host,
  lib,
  pkgs,
  ...
}: let
  # Directories whose projects may configure ESLint and Ruby LSP. Both servers
  # run code from the project they open, so they stay off everywhere else; add
  # a directory here to trust the repositories inside it.
  trustedProjectRoots = [
    "${host.homeDirectory}/WebstormProjects"
    "${host.homeDirectory}/Projects"
    "${host.homeDirectory}/code"
  ];

  flake = "builtins.getFlake \"git+file://${host.nixConfig}\"";
  configuration =
    if host.platform == "nixos"
    then "nixosConfigurations.${host.key}"
    else "darwinConfigurations.${host.key}";
in {
  programs.nixvim = {
    plugins = {
      lsp = {
        enable = true;
        servers = {
          lua_ls.enable = true;
          pyright.enable = true;
          ts_ls.enable = true;
          eslint = {
            enable = true;
            # ESLint loads the project's configuration and prefers the
            # project's own server binary when one is installed.
            extraOptions.root_dir.__raw = "trusted_root_dir(\"eslint\")";
          };
          html.enable = true;
          cssls.enable = true;
          jsonls.enable = true;
          yamlls.enable = true;
          clangd.enable = true;
          zls.enable = true;
          markdown_oxide = {
            enable = true;
            package = pkgs.markdown-oxide;
          };
          ruby_lsp = {
            enable = true;
            # Ruby LSP must not inherit Nixvim's immutable GEM_HOME: it creates
            # a composed bundle and installs the Bundler version from Gemfile.lock.
            package = null;
            cmd = [
              "env"
              "-u"
              "GEM_HOME"
              "ruby-lsp"
            ];
            extraOptions.root_dir.__raw = "trusted_root_dir(\"ruby_lsp\")";
          };
        };
        keymaps = {
          diagnostic = {
            "[d" = "goto_prev";
            "]d" = "goto_next";
          };
        };
      };

      conform-nvim = {
        enable = true;
        settings = {
          formatters_by_ft = {
            nix = ["alejandra"];
            lua = ["stylua"];
            javascript = ["prettierd"];
            typescript = ["prettierd"];
            javascriptreact = ["prettierd"];
            typescriptreact = ["prettierd"];
            css = ["prettierd"];
            html = ["prettierd"];
            markdown = ["prettierd"];
            "markdown.mdx" = ["prettierd"];
            sh = ["shfmt"];
          };
          format_on_save = {
            lsp_fallback = true;
          };
        };
      };
    };

    # Defined before any vim.lsp.config call so the gated servers can use it.
    lsp.luaConfig.pre = ''
      local trusted_project_roots = {${lib.concatMapStrings (root: "\n  \"${root}\",") trustedProjectRoots}
      }

      local function absolute_directory(directory)
        if type(directory) ~= "string" or directory == "" then
          return nil
        end

        local path = vim.fs.normalize(vim.fn.fnamemodify(directory, ":p"))
        local resolved = vim.uv.fs_realpath(path)
        return (vim.fs.normalize(resolved or path):gsub("(.)/+$", "%1"))
      end

      local function is_trusted_project(directory)
        local path = absolute_directory(directory)
        if not path then
          return false
        end

        for _, root in ipairs(trusted_project_roots) do
          local trusted = absolute_directory(root)
          if trusted and (path == trusted or vim.startswith(path, trusted .. "/")) then
            return true
          end
        end

        return false
      end

      local reported_projects = {}

      -- Wraps a server's own root directory resolution and starts the server
      -- only for trusted projects. Its defaults are read while the upstream
      -- config is still in place: reading them from the returned function
      -- would find this wrapper instead.
      local function trusted_root_dir(server)
        local defaults = vim.lsp.config[server] or {}
        local root_dir = defaults.root_dir
        local root_markers = defaults.root_markers or { ".git" }

        return function(bufnr, on_dir)
          local function start_if_trusted(directory)
            if is_trusted_project(directory) then
              on_dir(directory)
              return
            end

            local key = server .. ":" .. (directory or "")
            if directory and not reported_projects[key] then
              reported_projects[key] = true
              vim.notify(
                string.format("[lsp] %s is off in %s: not a trusted project root", server, directory),
                vim.log.levels.WARN
              )
            end
          end

          if type(root_dir) == "function" then
            root_dir(bufnr, start_if_trusted)
          elseif type(root_dir) == "string" then
            start_if_trusted(root_dir)
          else
            start_if_trusted(vim.fs.root(bufnr, root_markers))
          end
        end
      end
    '';

    lsp.servers.nixd.enable = true;
    lsp.servers.nixd.config.settings.nixd = {
      nixpkgs.expr = "import (import ((${flake}).outPath + \"/.tack\")).nixpkgs { system = \"${host.system}\"; config.allowUnfree = true; }";
      options = {
        ${host.platform}.expr = "(${flake}).${configuration}.options";
        home-manager.expr = "(${flake}).${configuration}.options.\"home-manager\".users.type.getSubOptions []";
      };
    };

    extraPackages = with pkgs; [
      ripgrep
      fd
      bat
      lazygit
      nixd
      typescript-language-server
      typescript
      vscode-langservers-extracted
      pyright
      lua-language-server
      zls
      markdown-oxide
      multimarkdown
      clang-tools
      (ruby_3_4.withPackages (ps: [ps.ruby-lsp]))
      stdenv.cc
      gnumake
      imagemagick
      prettierd
      stylua
      shfmt
      alejandra
      figlet
      toilet
    ];
  };
}
