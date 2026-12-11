// Bundles the extension host code, the webview and (with --tests) the unit tests.
import * as esbuild from "esbuild";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const args = new Set(process.argv.slice(2));
const production = args.has("--production");
const watch = args.has("--watch");

const common = {
  bundle: true,
  sourcemap: production ? false : "linked",
  minify: production,
  logLevel: "info",
  target: "es2022",
};

const configs = [
  {
    ...common,
    entryPoints: ["src/extension.ts"],
    outfile: "out/extension.js",
    platform: "node",
    format: "cjs",
    external: ["vscode"],
  },
  {
    ...common,
    entryPoints: ["webview/main.ts"],
    outfile: "out/webview.js",
    platform: "browser",
    format: "iife",
  },
];

if (!production) {
  // Host-side session code without the vscode module, used by the browser preview server.
  configs.push({
    ...common,
    entryPoints: ["src/core/session.ts"],
    outfile: "out/session.js",
    platform: "node",
    format: "cjs",
  });
}

if (args.has("--vscode-tests")) {
  configs.push({
    ...common,
    entryPoints: ["test-vscode/index.ts"],
    outfile: "out/test-vscode/index.js",
    platform: "node",
    format: "cjs",
    external: ["vscode"],
  });
}

if (args.has("--tests")) {
  const tests = readdirSync("test").filter((f) => f.endsWith(".test.ts"));
  configs.push({
    ...common,
    entryPoints: tests.map((f) => join("test", f)),
    outdir: "out/test",
    platform: "node",
    format: "cjs",
    sourcemap: "inline",
  });
}

if (watch) {
  for (const c of configs) {
    const ctx = await esbuild.context(c);
    await ctx.watch();
  }
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
}
