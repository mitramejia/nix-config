{
  config,
  host,
  lib,
  pkgs,
  unstablePkgs,
  ...
}: let
  enabled = host.key == "macos";
  port = 18971;
  revision = "0c4927ce10ab23ff85db09c5bbede49dbebe1cb1";
  weights = "${host.homeDirectory}/.cache/huggingface/hub/models--mlx-community--Mellum2.1-12B-A2.5B-Thinking-6bit/snapshots/${revision}";
  # The source MLX build has no Metal kernels. Use the pinned Darwin wheels;
  # mlx-bin is absent from the stable nixpkgs pin, so use the unstable set.
  python = unstablePkgs.python3.withPackages (ps: [(ps.mlx-lm.override {mlx = ps.mlx-bin;})]);
in {
  private.openCodeMutableConfigPlatform = {
    opencode = {
      seed = {
        permission = "allow";
        providers = lib.optionalAttrs enabled {
          mellum-local = {
            name = "Mellum (local Metal)";
            package = "@opencode/ai/providers/openai-compatible";
            settings.baseURL = "http://127.0.0.1:${toString port}/v1";
            models.thinking-6bit = {
              name = "Mellum 2.1 Thinking 6-bit";
              compatibility = {
                reasoningField = "reasoning";
                maxTokensField = "max_tokens";
              };
              capabilities = {
                tools = true;
                input = ["text"];
                output = ["text"];
              };
              limit = {
                context = 32768;
                output = 2048;
              };
            };
          };
          # Started on demand, outside Home Manager. Neither server reports
          # models in a form OpenCode discovers, so add model IDs to these
          # providers in opencode.json; the reconciler keeps them.
          mlx = {
            name = "MLX LM";
            package = "@opencode/ai/providers/openai-compatible";
            settings.baseURL = "http://localhost:8888/v1";
          };
          omlx = {
            name = "oMLX";
            package = "@opencode/ai/providers/openai-compatible";
            settings = {
              baseURL = "http://127.0.0.1:8000/v1";
              apiKey = "{env:OMLX_API_KEY}";
            };
          };
        };
      };
    };
    # Retain the private.tui alias; the shared reconciler writes V2 cli.json.
    tui.seed.keybinds.leader = "ctrl+x";
  };

  xdg.configFile = lib.mkIf enabled {
    "opencode/agents/local-code-scout.md".source = ./local-code-scout.md;
    "opencode/agents/planner.md".source = lib.mkForce (pkgs.writeText "opencode-macos-planner.md" (builtins.readFile ../common/opencode/agents/planner.md
      + ''

        On this Mac, prefer `local-code-scout` for one literal, repository-local
        file or symbol lookup that can be answered with a path:line citation.
        Give it the search term and directory. Keep ordinary scout as the default
        for broader investigation and external sources; general triage stays with
        triage. If the local lookup fails or is uncertain, report that explicitly;
        do not silently re-run it on a cloud model.
      ''));
  };

  launchd.agents.mellum-local = lib.mkIf enabled {
    enable = true;
    config = {
      ProgramArguments = ["${python}/bin/python3" "${./mellum-local.py}" weights];
      EnvironmentVariables = {
        HF_HUB_OFFLINE = "1";
        TOKENIZERS_PARALLELISM = "false";
      };
      # launchd owns the listener. Wait=true passes it on stdin to one worker.
      inetdCompatibility.Wait = true;
      Sockets.Listener = {
        SockNodeName = "127.0.0.1";
        SockFamily = "IPv4";
        SockServiceName = toString port;
      };
    };
  };

  assertions = [
    {
      assertion = !enabled || (builtins.head config.private.openCodeMutableConfigIntent).seed.providers.mellum-local.models ? thinking-6bit;
      message = "The local scout requires an explicit Mellum model in the Darwin provider catalog.";
    }
    {
      assertion = let
        intent = config.private.openCodeMutableConfigIntent;
      in
        (builtins.elemAt intent 0).seed.permission
        == "allow"
        && (builtins.elemAt intent 1).seed.keybinds.leader == "ctrl+x";
      message = "Darwin OpenCode policy must retain its permission and CLI settings.";
    }
  ];
}
