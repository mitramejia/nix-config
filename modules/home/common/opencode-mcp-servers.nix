{lib}: let
  mcp = import ./mcp-servers.nix;
  catalog = mcp.catalog;
  servers = lib.genAttrs mcp.membership.opencode (
    name: {
      type = "remote";
      url = catalog.${name}.url;
    }
  );
in rec {
  homeManager =
    servers
    // {
      github =
        servers.github
        // {
          oauth = false;
          headers.Authorization = "Bearer {env:GITHUB_PAT_TOKEN}";
        };
      context7 =
        servers.context7
        // {
          headers.CONTEXT7_API_KEY = "{env:CONTEXT7_API_KEY}";
        };
      # Google's Gmail MCP needs a Web OAuth client created with "Use this
      # client for an AI-powered agent" (see the Gmail MCP section in modules/home/common/opencode/README.md). The
      # secret stays in the environment, never in the repo.
      gmail =
        servers.gmail
        // {
          oauth = {
            client_id = "{env:GMAIL_MCP_CLIENT_ID}";
            client_secret = "{env:GMAIL_MCP_CLIENT_SECRET}";
            scope = "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify";
            callback_port = 19876;
            redirect_uri = "http://127.0.0.1:19876/callback";
          };
        };
    };

  opencode =
    lib.mapAttrs (
      _: server:
        if server ? url
        then server
        else
          (builtins.removeAttrs server ["args"])
          // {
            type = "local";
            command = [server.command] ++ server.args;
          }
    )
    homeManager;
}
