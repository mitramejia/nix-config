{lib}: let
  mcp = import ./mcp-servers.nix;
  catalog = mcp.catalog;
  servers = lib.genAttrs mcp.membership.opencode (
    name: {
      type = "remote";
      url = catalog.${name}.url;
    }
  );
  # One redirect URI serves every Google Workspace server, so the OAuth client
  # needs no extra callback registration.
  # The client ID is public by design (Google puts it in every authorization
  # URL); only the secret stays in 1Password and the environment.
  googleOAuth = scope: {
    client_id = "8315025857-tlcijo6hi9uibnn3j411d2p9pt7mmmer.apps.googleusercontent.com";
    client_secret = "{env:GMAIL_MCP_CLIENT_SECRET}";
    inherit scope;
    callback_port = 19876;
    redirect_uri = "http://127.0.0.1:19876/callback";
  };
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
      # Studio's MCP endpoint shares the provider's port and key
      # (UNSLOTH_API_KEY, from the 1Password environment).
      unsloth-studio =
        servers.unsloth-studio
        // {
          oauth = false;
          headers.Authorization = "Bearer {env:UNSLOTH_API_KEY}";
        };
      # Google's Workspace MCP servers share the Gmail OAuth client (created with
      # "Use this client for an AI-powered agent"; see the Gmail MCP section in
      # modules/home/common/opencode/README.md). The Drive and Sheets APIs must be
      # enabled on that client's project. The secret stays in the environment.
      gmail =
        servers.gmail
        // {
          oauth = googleOAuth "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify";
        };
      drive =
        servers.drive
        // {
          oauth = googleOAuth "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";
        };
      sheets =
        servers.sheets
        // {
          oauth = googleOAuth "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets.readonly https://www.googleapis.com/auth/spreadsheets";
        };
    };

  opencode =
    lib.mapAttrs (
      _: server:
        if server ? url
        then server
        else
          (builtins.removeAttrs server ["args" "env"])
          // {
            type = "local";
            command = [server.command] ++ server.args;
          }
          // lib.optionalAttrs (server ? env) {environment = server.env;}
    )
    homeManager;
}
