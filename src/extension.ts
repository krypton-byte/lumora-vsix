import * as vscode from "vscode";
import { PythonWorker } from "./pythonWorker";
import { LumoraPreviewPanel, type RenderInfo } from "./previewPanel";

const MARKER = "# @lumora-file-preview";
const RENDER_SCALE = 0.5;

let worker: PythonWorker | undefined;
let panel: LumoraPreviewPanel | undefined;
let debounceTimer: NodeJS.Timeout | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;

/** Known preview classes for the current file */
let currentFilePath: string | undefined;
let currentClasses: string[] = [];

// ─── Helpers ──────────────────────────────────────────────────────────

function isLumoraPreviewFile(doc: vscode.TextDocument): boolean {
  if (doc.languageId !== "python" || doc.lineCount === 0) {
    return false;
  }
  return doc.lineAt(0).text.trim().startsWith(MARKER);
}

function updateContextKey(editor: vscode.TextEditor | undefined) {
  const isPreview = editor ? isLumoraPreviewFile(editor.document) : false;
  vscode.commands.executeCommand("setContext", "lumora.isPreviewFile", isPreview);
}

function updateStatusBar(state: "idle" | "rendering" | "ready" | "error", detail?: string) {
  if (!statusBarItem) {
    return;
  }
  switch (state) {
    case "idle":
      statusBarItem.text = "$(eye) Lumora";
      statusBarItem.tooltip = "Lumora Preview — idle";
      statusBarItem.color = undefined;
      break;
    case "rendering":
      statusBarItem.text = "$(sync~spin) Lumora";
      statusBarItem.tooltip = `Rendering ${detail || ""}...`;
      statusBarItem.color = undefined;
      break;
    case "ready":
      statusBarItem.text = "$(check) Lumora";
      statusBarItem.tooltip = `Lumora Preview — ${detail || "ready"}`;
      statusBarItem.color = undefined;
      break;
    case "error":
      statusBarItem.text = "$(warning) Lumora";
      statusBarItem.tooltip = `Lumora Preview — error: ${detail || ""}`;
      statusBarItem.color = new vscode.ThemeColor("statusBarItem.errorForeground");
      break;
  }
}

// ─── Activation ────────────────────────────────────────────────────────

export function activate(context: vscode.ExtensionContext) {
  // Status bar
  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  statusBarItem.command = "lumora.openPreview";
  statusBarItem.text = "$(eye) Lumora";
  statusBarItem.tooltip = "Lumora Preview";
  context.subscriptions.push(statusBarItem);

  // Commands
  context.subscriptions.push(
    vscode.commands.registerCommand("lumora.openPreview", () =>
      openPreview(context)
    )
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("lumora.refreshPreview", () =>
      refreshPreview(context)
    )
  );

  // Initial state
  updateContextKey(vscode.window.activeTextEditor);
  updateStatusBarVisibility(vscode.window.activeTextEditor);

  // Editor change
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      updateContextKey(editor);
      updateStatusBarVisibility(editor);

      if (editor && isLumoraPreviewFile(editor.document)) {
        if (!panel) {
          openPreview(context);
        } else {
          scheduleUpdate(context, editor.document);
        }
      }
    })
  );

  // Text change (debounced)
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((e) => {
      const activeEditor = vscode.window.activeTextEditor;
      if (activeEditor && e.document === activeEditor.document) {
        updateContextKey(activeEditor);
        updateStatusBarVisibility(activeEditor);
        if (isLumoraPreviewFile(e.document) && panel) {
          scheduleUpdate(context, e.document);
        }
      }
    })
  );

  // Save → immediate update
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (isLumoraPreviewFile(doc) && panel) {
        triggerUpdate(context, doc);
      }
    })
  );
}

function updateStatusBarVisibility(editor: vscode.TextEditor | undefined) {
  if (!statusBarItem) {
    return;
  }
  if (editor && isLumoraPreviewFile(editor.document)) {
    statusBarItem.show();
  } else if (!panel) {
    statusBarItem.hide();
  }
}

// ─── Preview lifecycle ────────────────────────────────────────────────

async function openPreview(context: vscode.ExtensionContext) {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isLumoraPreviewFile(editor.document)) {
    vscode.window.showWarningMessage(
      "Lumora Preview: File must start with '# @lumora-file-preview'."
    );
    return;
  }

  if (!worker) {
    worker = new PythonWorker(context);
    try {
      updateStatusBar("rendering", "starting worker");
      await worker.start();
      updateStatusBar("idle");
    } catch (e: any) {
      vscode.window.showErrorMessage(
        `Lumora Preview: Failed to start Python worker: ${e.message}`
      );
      updateStatusBar("error", e.message);
      worker = undefined;
      return;
    }
  }

  if (!panel) {
    panel = new LumoraPreviewPanel(context, (classname: string) =>
      handleTabSelect(classname)
    );
    panel.onDispose(() => {
      panel = undefined;
      updateStatusBar("idle");
    });
    panel.onRefresh(() => refreshPreview(context));
  }

  panel.reveal();
  statusBarItem?.show();
  await triggerUpdate(context, editor.document);
}

async function refreshPreview(context: vscode.ExtensionContext) {
  const editor = vscode.window.activeTextEditor;
  if (editor && isLumoraPreviewFile(editor.document)) {
    await triggerUpdate(context, editor.document);
  }
}

function scheduleUpdate(
  context: vscode.ExtensionContext,
  doc: vscode.TextDocument
) {
  if (!panel) {
    return;
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => triggerUpdate(context, doc), 800);
}

async function triggerUpdate(
  context: vscode.ExtensionContext,
  doc: vscode.TextDocument
) {
  if (!worker || !panel) {
    return;
  }

  if (doc.isDirty) {
    await doc.save();
  }

  const filePath = doc.uri.fsPath;
  currentFilePath = filePath;

  // Use combined discover_and_render for efficiency (1 round-trip)
  const activeClass = panel.getActiveClassName();
  updateStatusBar("rendering", activeClass || "discovering");

  try {
    const result = await worker.sendCommand({
      cmd: "discover_and_render",
      file: filePath,
      classname: activeClass || null,
      scale: RENDER_SCALE,
    });

    if (result.error && (!result.classes || result.classes.length === 0)) {
      panel.showError(result.error);
      updateStatusBar("error", "render failed");
      return;
    }

    const newClasses: string[] = result.classes || [];
    currentClasses = newClasses;
    panel.syncTabs(newClasses);

    if (newClasses.length === 0) {
      panel.showEmpty();
      updateStatusBar("ready", "no classes");
      return;
    }

    // Apply rendered image if available
    if (result.classname && result.image_base64) {
      const info: RenderInfo = {
        image_base64: result.image_base64,
        width: result.width,
        height: result.height,
        design_width: result.design_width,
        design_height: result.design_height,
        render_ms: result.render_ms,
      };
      panel.setClassImage(result.classname, info);
      updateStatusBar("ready", `${result.classname} · ${result.render_ms}ms`);
    } else if (result.error) {
      const cn = result.classname || newClasses[0]!;
      panel.setClassError(cn, result.error);
      updateStatusBar("error", "render failed");
    }
  } catch (e: any) {
    panel.showError(e.message);
    updateStatusBar("error", e.message);
  }
}

async function handleTabSelect(classname: string) {
  if (!worker || !currentFilePath || !panel) {
    return;
  }

  panel.setLoading(classname);
  updateStatusBar("rendering", classname);

  try {
    const result = await worker.sendCommand({
      cmd: "render",
      file: currentFilePath,
      classname,
      scale: RENDER_SCALE,
    });

    if (result.error) {
      panel.setClassError(classname, result.error);
      updateStatusBar("error", "render failed");
    } else {
      const info: RenderInfo = {
        image_base64: result.image_base64,
        width: result.width,
        height: result.height,
        design_width: result.design_width,
        design_height: result.design_height,
        render_ms: result.render_ms,
      };
      panel.setClassImage(classname, info);
      updateStatusBar("ready", `${classname} · ${result.render_ms}ms`);
    }
  } catch (e: any) {
    panel.setClassError(classname, e.message);
    updateStatusBar("error", e.message);
  }
}

// ─── Deactivation ──────────────────────────────────────────────────────

export function deactivate() {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  if (worker) {
    worker.shutdown();
    worker = undefined;
  }
  if (panel) {
    panel.dispose();
    panel = undefined;
  }
}
