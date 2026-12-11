// Automated check in a real VS Code: a separate instance with a throwaway profile opens each data set and
// saves a screenshot through the extension. Usage:
//   node scripts/vscode-smoke.mjs [--production] <output dir> <file or case> [...]
// Uses the installed VS Code (VSCODE_PATH, or the default macOS location) or downloads one.
import { runTests } from "@vscode/test-electron";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const production = argv.includes("--production"); // check the minified bundles that go into the VSIX
const [outDir, ...cases] = argv.filter((a) => a !== "--production");
if (!outDir || cases.length === 0) {
  console.error("usage: node scripts/vscode-smoke.mjs <output dir> <file or case> [...]");
  process.exit(2);
}
execFileSync("node", [join(root, "scripts", "build.mjs"), "--vscode-tests", ...(production ? ["--production"] : [])], { stdio: "inherit" });
const out = resolve(outDir);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "cfdv-vscode-"));
const mac = "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const vscodeExecutablePath = process.env.VSCODE_PATH || (existsSync(mac) ? mac : undefined);
try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, "out", "test-vscode", "index.js"),
    launchArgs: ["--user-data-dir", join(profile, "user"), "--extensions-dir", join(profile, "ext"), "--disable-extensions", "--disable-workspace-trust", "--new-window"],
    extensionTestsEnv: {
      CFD_VIEWER_TEST_DIR: out,
      CFD_VIEWER_TEST_CASES: JSON.stringify(cases.map((c) => resolve(c))),
      // Optional: an OpenFOAM case in the list in which a new time folder is written while it is open.
      CFD_VIEWER_TEST_WATCH: process.env.CFD_VIEWER_TEST_WATCH ? resolve(process.env.CFD_VIEWER_TEST_WATCH) : "",
    },
  });
  console.log(`VS Code check passed; screenshots in ${out}`);
} finally {
  rmSync(profile, { recursive: true, force: true });
}
