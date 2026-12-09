{
  config,
  host,
  lib,
  ...
}: let
  enabled = host.key == "macos";
in {
  private.openCodeMutableConfigPlatform = {
    opencode = {
      seed = {
        providers = lib.optionalAttrs enabled {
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

  assertions = [
    {
      assertion = let
        intent = config.private.openCodeMutableConfigIntent;
      in
        (builtins.elemAt intent 0).seed.permissions
        == [
          {
            action = "*";
            resource = "*";
            effect = "allow";
          }
        ]
        && (builtins.elemAt intent 1).seed.keybinds.leader == "ctrl+x";
      message = "Darwin OpenCode policy must retain its permission and CLI settings.";
    }
  ];
}
