{
  pkgs,
  unstablePkgs,
  config,
  upstreamPackage,
}:
pkgs.runCommand "opencode-local-plugins" {
  nativeBuildInputs = [unstablePkgs.bun config.private.rtkPackage];
} ''
  cp -R ${./plugins} plugins
  cp -R ${./model-router} model-router
  cp ${./plugins.test.ts} plugins.test.ts
  bun test plugins.test.ts model-router/router.test.ts model-router/plugin.test.ts
  mkdir upstream
  cp -R ${upstreamPackage.src}/packages upstream/packages
  chmod -R u+w upstream/packages
  cp -R ${upstreamPackage.node_modules}/. upstream/
  cp -R ${./plugins} upstream/packages/plugin/check-plugins
  cp -R ${./model-router} upstream/packages/plugin/model-router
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
    include = ["check-plugins/**/*.ts" "model-router/config.ts" "model-router/index.ts" "model-router/plugin.ts" "model-router/policy.ts" "model-router/routing.ts" "model-router/transport.ts"];
  })} upstream/packages/plugin/check-tsconfig.json
  set -- upstream/packages/plugin/node_modules/typescript/bin/tsc*
  test "$#" -eq 1
  bun "$1" -p upstream/packages/plugin/check-tsconfig.json
  mkdir "$out"
''
