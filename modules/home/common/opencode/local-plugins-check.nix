{
  pkgs,
  unstablePkgs,
  config,
  upstreamPackage,
  pluginNodeModules,
}:
pkgs.runCommand "opencode-local-plugins" {
  nativeBuildInputs = [unstablePkgs.bun config.private.rtkPackage];
} ''
  cp -R ${./plugins} plugins
  cp ${./plugins.test.ts} plugins.test.ts
  bun test plugins.test.ts
  mkdir upstream
  cp -R ${upstreamPackage.src}/packages upstream/packages
  chmod -R u+w upstream/packages
  cp -R ${pluginNodeModules}/. upstream/
  cp -R ${./plugins} upstream/packages/plugin/check-plugins
  cp -R ${./model-router} upstream/packages/plugin/model-router
  cp -R ${./model-router-tui} upstream/packages/plugin/model-router-tui
  chmod -R u+w upstream/packages/plugin/model-router upstream/packages/plugin/model-router-tui
  # No test may append to a real decision log, even one that forgets to move it.
  export MODEL_ROUTER_DECISION_LOG="$PWD/decision-log/decisions.jsonl"
  # The router imports effect, which resolves from the plugin package's dependencies.
  (cd upstream/packages/plugin/model-router && bun test)
  (cd upstream/packages/plugin/model-router-tui && bun test)
  cp ${pkgs.writeText "opencode-local-plugin-tsconfig.json" (builtins.toJSON {
    compilerOptions = {
      target = "ESNext";
      module = "ESNext";
      moduleResolution = "Bundler";
      customConditions = ["bun"];
      types = ["bun"];
      strict = true;
      skipLibCheck = true;
      noEmit = true;
    };
    include = ["check-plugins/**/*.ts" "model-router/**/*.ts" "model-router-tui/notices.ts" "model-router-tui/notices.test.ts"];
  })} upstream/packages/plugin/check-tsconfig.json
  set -- upstream/packages/plugin/node_modules/typescript/bin/tsc*
  test "$#" -eq 1
  bun "$1" -p upstream/packages/plugin/check-tsconfig.json
  mkdir "$out"
''
