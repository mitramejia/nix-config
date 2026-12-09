{
  config,
  pkgs,
  unstablePkgs,
  ...
}: {
  # 1Password Environments MCP server. It ships inside the desktop app
  # (8.12.48+) and never returns secret values. Enable it in 1Password under
  # Settings > Developer > Integrate with MCP clients.
  private.openCodeMutableConfigPlatform.opencode.seed.mcp.servers."1password" = {
    type = "local";
    command = ["${unstablePkgs._1password-gui}/share/1password/1password-mcp"];
  };
}
