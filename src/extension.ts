import * as vscode from "vscode";
import { appendFileSync, existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { openDataset } from "./core/datasets";
import { ViewerSession } from "./core/session";
import { writeStream } from "./core/csv";
import type { HostMessage, ViewMessage, ViewerSettings } from "./shared/protocol";

const VIEW_TYPE = "cfdViewer.viewer";
let output: vscode.OutputChannel;
/** Set by the automated VS Code check (scripts/vscode-smoke.mjs): log to a file and save images without a dialog. */
const TEST_DIR = process.env.CFD_VIEWER_TEST_DIR;
const panels = new Set<vscode.WebviewPanel>();

function log(line: string): void {
  output.appendLine(line);
  if (TEST_DIR) appendFileSync(join(TEST_DIR, "log.txt"), line + "\n");
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("CFD Viewer");
  context.subscriptions.push(output);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, new CfdEditorProvider(context), {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("cfdViewer.open", async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) return vscode.commands.executeCommand("cfdViewer.openDialog");
      await openTarget(context, target);
    }),
    vscode.commands.registerCommand("cfdViewer._snapshotAll", () => {
      for (const p of panels) void p.webview.postMessage({ type: "snapshot" } satisfies HostMessage);
    }),
    vscode.commands.registerCommand("cfdViewer._selfTestAll", () => {
      for (const p of panels) void p.webview.postMessage({ type: "selfTest" } satisfies HostMessage);
    }),
    vscode.commands.registerCommand("cfdViewer.openDialog", async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: "Open in CFD Viewer",
        filters: {
          "CFD data": ["vtu", "vtp", "vts", "vtr", "vti", "vtm", "pvd", "vtk", "series", "foam", "OpenFOAM"],
          "All files": ["*"],
        },
      });
      if (picked?.[0]) await openTarget(context, picked[0]);
    }),
  );
}

export function deactivate(): void {}

/** Files with a CFD Viewer editor open through the custom editor; folders and other files get a panel. */
async function openTarget(context: vscode.ExtensionContext, uri: vscode.Uri): Promise<void> {
  const path = uri.fsPath;
  const isDir = existsSync(path) && statSync(path).isDirectory();
  if (!isDir && /\.(vtu|vtp|vts|vtr|vti|vtm|pvd|vtk|series|foam|openfoam)$/i.test(path)) {
    await vscode.commands.executeCommand("vscode.openWith", uri, VIEW_TYPE);
    return;
  }
  const title = isDir ? basename(path) : basename(dirname(path));
  const panel = vscode.window.createWebviewPanel(VIEW_TYPE, title, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "out"), vscode.Uri.joinPath(context.extensionUri, "media")],
  });
  await attachViewer(context, panel, path);
}

class CfdEditorProvider implements vscode.CustomReadonlyEditorProvider {
  constructor(private readonly context: vscode.ExtensionContext) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => {} };
  }

  async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "out"), vscode.Uri.joinPath(this.context.extensionUri, "media")],
    };
    await attachViewer(this.context, panel, document.uri.fsPath);
  }
}

function readSettings(): ViewerSettings {
  const c = vscode.workspace.getConfiguration("cfdViewer");
  const zoom = Number(c.get("zoomSpeed", 1));
  return {
    background: c.get("background", "theme"),
    colormap: c.get("colormap", "Turbo"),
    zoomSpeed: Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
  };
}

async function attachViewer(context: vscode.ExtensionContext, panel: vscode.WebviewPanel, path: string): Promise<void> {
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, "media", "icon.png");
  panel.webview.html = webviewHtml(context, panel.webview);
  // Replies that arrive after the viewer was closed (a field, a saved file) are dropped.
  let disposed = false;
  const post = (m: HostMessage) => {
    if (!disposed) void panel.webview.postMessage(m).then(undefined, () => undefined);
  };
  const disposables: vscode.Disposable[] = [];
  panels.add(panel);
  panel.onDidDispose(() => {
    disposed = true;
    panels.delete(panel);
    disposables.forEach((d) => d.dispose());
  });

  let session: ViewerSession | null = null;
  const pending: ViewMessage[] = [];
  disposables.push(
    panel.webview.onDidReceiveMessage((m: ViewMessage) => {
      if (session) void session.handle(m);
      else pending.push(m);
    }),
  );

  try {
    const config = vscode.workspace.getConfiguration("cfdViewer");
    const dataset = await openDataset(path, { loadCompanionFiles: config.get("loadCompanionFiles", true) });
    panel.title = dataset.title;
    session = new ViewerSession(dataset, {
      post,
      settings: readSettings,
      log: (s) => log(`[${dataset.title}] ${s}`),
      saveImage: async (dataUrl, suggestedName) => {
        const target = TEST_DIR
          ? vscode.Uri.file(join(TEST_DIR, suggestedName))
          : await vscode.window.showSaveDialog({
              defaultUri: vscode.Uri.file(join(dataset.watchDir, suggestedName)),
              filters: { "PNG image": ["png"] },
            });
        if (!target) return null;
        const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
        await writeFile(target.fsPath, Buffer.from(base64, "base64"));
        log(`[${dataset.title}] saved ${target.fsPath}`);
        if (!TEST_DIR) void vscode.window.showInformationMessage(`Saved ${basename(target.fsPath)}`);
        return target.fsPath;
      },
      saveCsv: async (suggestedName, fill) => {
        const target = TEST_DIR
          ? vscode.Uri.file(join(TEST_DIR, suggestedName))
          : await vscode.window.showSaveDialog({
              defaultUri: vscode.Uri.file(join(dataset.watchDir, suggestedName)),
              filters: { "CSV table": ["csv"] },
            });
        if (!target) return null;
        const rows = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Writing ${basename(target.fsPath)}` },
          () => writeStream(target.fsPath, fill),
        );
        log(`[${dataset.title}] saved ${target.fsPath} (${rows} rows)`);
        if (!TEST_DIR) void vscode.window.showInformationMessage(`Saved ${basename(target.fsPath)} (${rows.toLocaleString()} rows)`);
        return target.fsPath;
      },
    });
    for (const m of pending.splice(0)) void session.handle(m);

    // New time steps written by a running solver appear without reopening the viewer.
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dataset.watchDir), "*"));
    let timer: NodeJS.Timeout | undefined;
    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void session?.reload().catch((e) => log(String(e))), 1500);
    };
    disposables.push(watcher, watcher.onDidCreate(onChange), watcher.onDidDelete(onChange), { dispose: () => clearTimeout(timer) });
    disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("cfdViewer")) post({ type: "settings", settings: readSettings() });
      }),
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log(`Failed to open ${path}: ${message}`);
    // The webview shows the error once it is ready.
    const fail = (m: ViewMessage) => {
      if (m.type === "ready") post({ type: "error", message, context: "open" });
    };
    pending.forEach(fail);
    disposables.push(panel.webview.onDidReceiveMessage(fail));
  }
}

function webviewHtml(context: vscode.ExtensionContext, webview: vscode.Webview): string {
  const script = webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "out", "webview.js"));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "media", "viewer.css"));
  const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: blob:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${style}" rel="stylesheet">
<title>CFD Viewer</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
