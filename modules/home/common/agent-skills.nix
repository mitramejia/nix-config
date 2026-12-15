{
  config,
  inputs,
  lib,
  unstablePkgs,
  ...
}: let
  # The herdr skills are fetched at eval time from the same tarball nixpkgs
  # builds herdr from, so they must be a plain fetchzip/fetchFromGitHub src.
  herdrSource = let
    src = unstablePkgs.herdr.src;
  in
    assert lib.assertMsg (
      builtins.isString (src.url or null)
      && (src.outputHashMode or null) == "recursive"
      && lib.hasPrefix "sha256-" (src.outputHash or "")
      && (src.stripRoot or true)
    ) "agent-skills.nix: unstablePkgs.herdr.src is no longer a plain unpacked tarball (fetchzip/fetchFromGitHub with url and SRI sha256 outputHash); nixpkgs changed how it fetches or patches herdr, so point the herdr skills source at a herdr flake input or a pinned fetchTree instead."; src;
  cursorTeamKitSkills = [
    "cursor-team-kit/check-compiler-errors"
    "cursor-team-kit/control-cli"
    "cursor-team-kit/control-ui"
    "cursor-team-kit/deslop"
    "cursor-team-kit/fix-ci"
    "cursor-team-kit/fix-merge-conflicts"
    "cursor-team-kit/get-pr-comments"
    "cursor-team-kit/loop-on-ci"
    "cursor-team-kit/make-pr-easy-to-review"
    "cursor-team-kit/new-branch-and-pr"
    "cursor-team-kit/pr-review-canvas"
    "cursor-team-kit/review-and-ship"
    "cursor-team-kit/run-smoke-tests"
    "cursor-team-kit/thermo-nuclear-code-quality-review"
    "cursor-team-kit/verify-this"
    "cursor-team-kit/weekly-review"
    "cursor-team-kit/what-did-i-get-done"
  ];

  expoSkills = [
    "expo/expo-upgrade"
    "expo/eas-app-stores"
    "expo/eas-hosting"
  ];
in {
  imports = [inputs.agent-skills.homeManagerModules.default];

  config = {
    programs.agent-skills = {
      enable = true;

      # Keep agent-owned system skills and unmanaged local archives out of sync.
      excludePatterns = ["/.system" "/.trash" "/synced"];

      sources = {
        mattpocock-productivity = {
          input = "mattpocock-skills";
          subdir = "skills/productivity";
          filter.maxDepth = 1;
        };

        mattpocock-engineering = {
          input = "mattpocock-skills";
          subdir = "skills/engineering";
          filter.maxDepth = 1;
        };

        cursor-team-kit = {
          input = "cursor-plugins";
          subdir = "cursor-team-kit/skills";
          idPrefix = "cursor-team-kit";
          filter.maxDepth = 1;
        };

        expo = {
          input = "expo-skills";
          subdir = "plugins/expo/skills";
          idPrefix = "expo";
          filter.maxDepth = 1;
        };

        e2e = {
          path = ../../../skills;
          subdir = "e2e";
          idPrefix = "e2e";
          filter.maxDepth = 2;
        };

        herdr = {
          # The skill catalog reads this at evaluation time on every platform, so
          # fetch it without import-from-derivation (see herdrSource).
          path =
            (builtins.fetchTree {
              type = "tarball";
              inherit (herdrSource) url;
              narHash = herdrSource.outputHash;
            }).outPath;
          subdir = "skills";
          filter.maxDepth = 1;
        };

        gh-open-pr-template = {
          path = ../../../skills;
          subdir = "gh-open-pr-template";
          filter.maxDepth = 1;
        };

        draft-mobile-platform-update = {
          path = ../../../skills;
          subdir = "draft-mobile-platform-update";
          filter.maxDepth = 1;
        };

        stage-commit-push = {
          path = ../../../skills;
          subdir = "stage-commit-push";
          filter.maxDepth = 1;
        };

        linear-issue-from-diff = {
          path = ../../../skills;
          subdir = "linear-issue-from-diff";
          filter.maxDepth = 1;
        };

        pr-review-style = {
          path = ../../../skills;
          subdir = "pr-review-style";
          filter.maxDepth = 1;
        };

        rewrite-text = {
          path = ../../../skills;
          subdir = "rewrite-text";
          filter.maxDepth = 1;
        };
      };

      skills.enable = cursorTeamKitSkills ++ expoSkills ++ ["herdr"];

      skills.enableAll = [
        "mattpocock-productivity"
        "mattpocock-engineering"
        "e2e"
        "gh-open-pr-template"
        "draft-mobile-platform-update"
        "stage-commit-push"
        "linear-issue-from-diff"
        "pr-review-style"
        "rewrite-text"
      ];

      targets = {
        opencode.enable = true;
        claude.enable = true;
      };
    };

    programs.mcp.servers =
      lib.mkForce
      (import ./opencode-mcp-servers.nix {
        inherit lib;
      })
      .homeManager;
  };
}
