{config, ...}: {
  private.openCodeMutableConfigPlatform = {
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
