# The router's runtime sources, relative to this directory: every TypeScript file except tests,
# plus classifier.json, the one classifier-name setting config.ts reads at runtime.
let
  sources = dir: prefix:
    builtins.concatLists (builtins.attrValues (builtins.mapAttrs (
        name: type:
          if type == "directory"
          then sources (dir + "/${name}") "${prefix}${name}/"
          else if builtins.match ".*\\.ts" name != null && builtins.match ".*\\.test\\.ts" name == null || name == "classifier.json"
          then ["${prefix}${name}"]
          else []
      )
      (builtins.readDir dir)));
in
  sources ./. ""
