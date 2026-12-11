// Runs inside a VS Code instance started by scripts/vscode-smoke.mjs: opens each data set in the viewer,
// waits until the webview reports the step it shows, and saves a PNG through the extension's save path.

import * as vscode from "vscode";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function run(): Promise<void> {
  const dir = process.env.CFD_VIEWER_TEST_DIR!;
  const cases = JSON.parse(process.env.CFD_VIEWER_TEST_CASES ?? "[]") as string[];
  const logFile = join(dir, "log.txt");
  const logText = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
  const pngs = () => readdirSync(dir).filter((f) => f.endsWith(".png"));
  const csvs = () => readdirSync(dir).filter((f) => f.endsWith(".csv"));
  const failures: string[] = [];
  for (const c of cases) {
    const before = logText().length;
    const nPng = pngs().length;
    const t0 = Date.now();
    try {
      const uri = vscode.Uri.file(c);
      if (statSync(c).isDirectory()) await vscode.commands.executeCommand("cfdViewer.open", uri);
      else await vscode.commands.executeCommand("vscode.openWith", uri, "cfdViewer.viewer");
      await waitFor(() => /showing step|Failed to open|Error:/.test(logText().slice(before)), 120000, `the viewer of ${c}`);
      const added = logText().slice(before);
      if (!/showing step/.test(added)) throw new Error(added.trim());
      console.log(`[cfd-viewer check] ${c}: shown after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      await sleep(2500); // let the field arrive and the view render
      await vscode.commands.executeCommand("cfdViewer._snapshotAll");
      await waitFor(() => pngs().length > nPng, 60000, `the PNG of ${c}`);
      if (/webview error|Error:/.test(logText().slice(before))) throw new Error(logText().slice(before).trim());
      // Arrows, streamlines, CSV of all fields and another PNG.
      const nCsv = csvs().length;
      // The PNG has the same name as the first one, so count the "saved" lines instead of the files.
      const savedPngs = () => (logText().slice(before).match(/saved [^\n]*\.png/g) ?? []).length;
      const nSaved = savedPngs();
      await vscode.commands.executeCommand("cfdViewer._selfTestAll");
      await waitFor(
        () => /self test:/.test(logText().slice(before)) && csvs().length > nCsv && savedPngs() > nSaved,
        60000,
        `the vectors, CSV and PNG of ${c}`,
      );
      console.log(`[cfd-viewer check] ${c}: ${/self test: [^\n]*/.exec(logText().slice(before))![0]}`);
      if (/webview error|Error:/.test(logText().slice(before))) throw new Error(logText().slice(before).trim());
      // A solver writing a new time folder: the open viewer must pick it up by itself.
      const watch = process.env.CFD_VIEWER_TEST_WATCH;
      if (watch && c.startsWith(watch)) {
        const times = readdirSync(watch).filter((d) => /^[0-9.eE+-]+$/.test(d)).sort((a, b) => Number(a) - Number(b));
        const last = times[times.length - 1];
        const added = join(watch, String(Number(last) * 2));
        cpSync(join(watch, last), added, { recursive: true });
        try {
          await waitFor(() => logText().slice(before).includes(`time steps: ${times.length + 1}`), 20000, "the new time step");
        } finally {
          rmSync(added, { recursive: true, force: true });
        }
      }
    } catch (e) {
      failures.push(`${c}: ${e instanceof Error ? e.message : String(e)}`);
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
  if (failures.length) throw new Error(failures.join("\n"));
}
