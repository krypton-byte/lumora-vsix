import * as vscode from "vscode";

export interface RenderInfo {
  image_base64: string;
  width: number;
  height: number;
  design_width: number;
  design_height: number;
  render_ms: number;
}

/**
 * Webview panel for Lumora preview.
 *
 * Uses postMessage to update content (no full HTML replacement → no flicker).
 * Features: tabbed classes, zoom/pan, checkerboard bg, render-time badge,
 * dimension info, full VSCode theme integration.
 */
export class LumoraPreviewPanel {
  private panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private onTabSelectCallback: (classname: string) => void;
  private onRefreshCallback: (() => void) | undefined;
  private onDisposeCallbacks: (() => void)[] = [];

  /** Current state */
  private tabs: string[] = [];
  private activeTab: string | undefined;
  private images: Map<string, RenderInfo> = new Map();
  private errors: Map<string, string> = new Map();
  private loading: Set<string> = new Set();
  private webviewReady = false;
  private pendingMessages: any[] = [];

  constructor(
    context: vscode.ExtensionContext,
    onTabSelect: (classname: string) => void
  ) {
    this.onTabSelectCallback = onTabSelect;

    this.panel = vscode.window.createWebviewPanel(
      "lumoraPreview",
      "Lumora Preview",
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    // Handle messages from the webview
    this.panel.webview.onDidReceiveMessage(
      (msg) => {
        switch (msg.type) {
          case "tabSelect":
            this.activeTab = msg.classname;
            this.onTabSelectCallback(msg.classname);
            break;
          case "refresh":
            this.onRefreshCallback?.();
            break;
          case "ready":
            this.webviewReady = true;
            this.flushPendingMessages();
            break;
        }
      },
      undefined,
      this.disposables
    );

    this.panel.onDidDispose(
      () => {
        this.disposeInternal();
      },
      undefined,
      this.disposables
    );

    // Set initial HTML (only once)
    this.panel.webview.html = this.getShellHtml();
  }

  onDispose(callback: () => void) {
    this.onDisposeCallbacks.push(callback);
  }

  onRefresh(callback: () => void) {
    this.onRefreshCallback = callback;
  }

  reveal() {
    this.panel.reveal(vscode.ViewColumn.Beside, true);
  }

  getActiveClassName(): string | undefined {
    return this.activeTab;
  }

  /**
   * Sync tabs with the given list of class names.
   */
  syncTabs(classNames: string[]) {
    for (const tab of this.tabs) {
      if (!classNames.includes(tab)) {
        this.images.delete(tab);
        this.errors.delete(tab);
        this.loading.delete(tab);
      }
    }

    this.tabs = classNames;

    if (this.activeTab && !classNames.includes(this.activeTab)) {
      this.activeTab = classNames.length > 0 ? classNames[0] : undefined;
    }
    if (!this.activeTab && classNames.length > 0) {
      this.activeTab = classNames[0];
    }

    this.postMessage({
      type: "syncTabs",
      tabs: classNames,
      activeTab: this.activeTab,
    });
  }

  setLoading(classname: string) {
    this.loading.add(classname);
    this.errors.delete(classname);
    this.postMessage({ type: "setLoading", classname });
  }

  setClassImage(classname: string, info: RenderInfo) {
    this.loading.delete(classname);
    this.errors.delete(classname);
    this.images.set(classname, info);
    this.postMessage({
      type: "setImage",
      classname,
      image_base64: info.image_base64,
      width: info.width,
      height: info.height,
      design_width: info.design_width,
      design_height: info.design_height,
      render_ms: info.render_ms,
    });
  }

  setClassError(classname: string, error: string) {
    this.loading.delete(classname);
    this.errors.set(classname, error);
    this.postMessage({ type: "setError", classname, error });
  }

  showError(error: string) {
    this.postMessage({ type: "globalError", error });
  }

  showEmpty() {
    this.tabs = [];
    this.activeTab = undefined;
    this.postMessage({ type: "syncTabs", tabs: [], activeTab: null });
  }

  dispose() {
    this.panel.dispose();
  }

  private disposeInternal() {
    for (const cb of this.onDisposeCallbacks) {
      cb();
    }
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  private postMessage(msg: any) {
    if (!this.webviewReady) {
      this.pendingMessages.push(msg);
      return;
    }
    this.panel.webview.postMessage(msg);
  }

  private flushPendingMessages() {
    for (const msg of this.pendingMessages) {
      this.panel.webview.postMessage(msg);
    }
    this.pendingMessages = [];
  }

  /**
   * The shell HTML is set only once. All subsequent updates use postMessage.
   */
  private getShellHtml(): string {
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
${this.getStyles()}
  </style>
</head>
<body>
  <div class="container">
    <div class="tab-bar" id="tabBar" style="display:none"></div>
    <div class="toolbar" id="toolbar" style="display:none">
      <div class="toolbar-left">
        <span class="info-badge" id="infoBadge"></span>
      </div>
      <div class="toolbar-right">
        <button class="icon-btn" id="btnZoomOut" title="Zoom Out">
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M3 8h10" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>
        </button>
        <span class="zoom-label" id="zoomLabel">100%</span>
        <button class="icon-btn" id="btnZoomIn" title="Zoom In">
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>
        </button>
        <button class="icon-btn" id="btnFit" title="Fit to View">
          <svg width="16" height="16" viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="1.5" stroke="currentColor" stroke-width="1.2" fill="none"/><path d="M5 2v12M11 2v12M2 5h12M2 11h12" stroke="currentColor" stroke-width="0.5" opacity="0.4" fill="none"/></svg>
        </button>
        <span class="toolbar-sep"></span>
        <button class="icon-btn" id="btnRefresh" title="Re-render (Ctrl+Shift+R)">
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M13.5 8A5.5 5.5 0 1 1 8 2.5M8 2.5V5l2.5-2.5L8 0" stroke="currentColor" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
    </div>
    <div class="content" id="content">
      <div class="empty-state" id="emptyState">
        <div class="empty-icon">
          <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" opacity="0.5"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
        </div>
        <div class="empty-title">No preview classes found</div>
        <div class="empty-hint">
          Add <code>__lumora_preview__ = True</code> to your Page subclass<br>
          or use the <code>@preview</code> decorator.
        </div>
      </div>
      <div class="viewport" id="viewport" style="display:none">
        <div class="checkerboard" id="checkerboard">
          <img id="previewImg" draggable="false" />
        </div>
      </div>
      <div class="loading-state" id="loadingState" style="display:none">
        <div class="spinner large"></div>
        <div class="loading-text" id="loadingText">Rendering...</div>
      </div>
      <div class="error-container" id="errorState" style="display:none">
        <div class="error-icon">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        </div>
        <div class="error-title" id="errorTitle">Render Error</div>
        <pre class="error-detail" id="errorDetail"></pre>
      </div>
    </div>
  </div>

  <script>
(function() {
  const vscode = acquireVsCodeApi();

  // State
  let tabs = [];
  let activeTab = null;
  let zoomLevel = 1;
  let isPanning = false;
  let panStart = { x: 0, y: 0 };
  let panOffset = { x: 0, y: 0 };
  let imgNatural = { w: 0, h: 0 };

  // Elements
  const tabBar = document.getElementById('tabBar');
  const toolbar = document.getElementById('toolbar');
  const content = document.getElementById('content');
  const viewport = document.getElementById('viewport');
  const checkerboard = document.getElementById('checkerboard');
  const previewImg = document.getElementById('previewImg');
  const loadingState = document.getElementById('loadingState');
  const loadingText = document.getElementById('loadingText');
  const errorState = document.getElementById('errorState');
  const errorTitle = document.getElementById('errorTitle');
  const errorDetail = document.getElementById('errorDetail');
  const emptyState = document.getElementById('emptyState');
  const infoBadge = document.getElementById('infoBadge');
  const zoomLabel = document.getElementById('zoomLabel');

  // Zoom buttons
  document.getElementById('btnZoomIn').onclick = () => setZoom(zoomLevel * 1.25);
  document.getElementById('btnZoomOut').onclick = () => setZoom(zoomLevel / 1.25);
  document.getElementById('btnFit').onclick = fitToView;
  document.getElementById('btnRefresh').onclick = () => vscode.postMessage({ type: 'refresh' });

  // Mouse wheel zoom
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    setZoom(zoomLevel * factor);
  }, { passive: false });

  // Pan with mouse drag
  viewport.addEventListener('mousedown', (e) => {
    if (e.button === 0) {
      isPanning = true;
      panStart = { x: e.clientX - panOffset.x, y: e.clientY - panOffset.y };
      viewport.style.cursor = 'grabbing';
    }
  });
  window.addEventListener('mousemove', (e) => {
    if (!isPanning) return;
    panOffset = { x: e.clientX - panStart.x, y: e.clientY - panStart.y };
    applyTransform();
  });
  window.addEventListener('mouseup', () => {
    isPanning = false;
    viewport.style.cursor = 'grab';
  });

  // Double-click to reset
  viewport.addEventListener('dblclick', () => {
    fitToView();
  });

  // Keyboard shortcut
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'R') {
      e.preventDefault();
      vscode.postMessage({ type: 'refresh' });
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '=') { e.preventDefault(); setZoom(zoomLevel * 1.25); }
    if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); setZoom(zoomLevel / 1.25); }
    if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); fitToView(); }
  });

  function setZoom(z) {
    zoomLevel = Math.max(0.1, Math.min(10, z));
    zoomLabel.textContent = Math.round(zoomLevel * 100) + '%';
    applyTransform();
  }

  function applyTransform() {
    checkerboard.style.transform = 'translate(' + panOffset.x + 'px,' + panOffset.y + 'px) scale(' + zoomLevel + ')';
  }

  function fitToView() {
    if (!imgNatural.w || !imgNatural.h) return;
    const vw = viewport.clientWidth - 32;
    const vh = viewport.clientHeight - 32;
    const fit = Math.min(vw / imgNatural.w, vh / imgNatural.h, 1);
    panOffset = { x: 0, y: 0 };
    setZoom(fit);
  }

  function showOnly(id) {
    emptyState.style.display = 'none';
    viewport.style.display = 'none';
    loadingState.style.display = 'none';
    errorState.style.display = 'none';
    if (id) document.getElementById(id).style.display = '';
  }

  function renderTabs() {
    if (tabs.length === 0) {
      tabBar.style.display = 'none';
      toolbar.style.display = 'none';
      showOnly('emptyState');
      return;
    }

    tabBar.style.display = '';
    toolbar.style.display = '';
    tabBar.innerHTML = tabs.map(name => {
      const isActive = name === activeTab;
      return '<div class=\"tab ' + (isActive ? 'active' : '') + '\" data-cn=\"' + esc(name) + '\">' +
        '<span class=\"tab-label\">' + esc(name) + '</span>' +
        '</div>';
    }).join('');

    // Attach click handlers
    tabBar.querySelectorAll('.tab').forEach(el => {
      el.addEventListener('click', () => {
        const cn = el.getAttribute('data-cn');
        activeTab = cn;
        renderTabs();
        vscode.postMessage({ type: 'tabSelect', classname: cn });
      });
    });
  }

  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  // Message handler
  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'syncTabs':
        tabs = msg.tabs || [];
        activeTab = msg.activeTab || null;
        renderTabs();
        if (tabs.length === 0) showOnly('emptyState');
        break;

      case 'setLoading':
        if (msg.classname === activeTab) {
          loadingText.textContent = 'Rendering ' + msg.classname + '...';
          showOnly('loadingState');
        }
        break;

      case 'setImage':
        if (msg.classname === activeTab) {
          previewImg.src = 'data:image/png;base64,' + msg.image_base64;
          imgNatural = { w: msg.width, h: msg.height };

          previewImg.onload = () => {
            showOnly('viewport');
            fitToView();
          };

          // Update info badge
          let info = msg.design_width + '×' + msg.design_height + ' design';
          info += '  ·  ' + msg.width + '×' + msg.height + ' rendered';
          info += '  ·  ' + msg.render_ms + 'ms';
          infoBadge.textContent = info;
        }
        // Also update the tab rendering dot
        renderTabs();
        break;

      case 'setError':
        if (msg.classname === activeTab) {
          errorTitle.textContent = 'Render Error — ' + msg.classname;
          errorDetail.textContent = msg.error;
          showOnly('errorState');
        }
        break;

      case 'globalError':
        errorTitle.textContent = 'Error';
        errorDetail.textContent = msg.error;
        showOnly('errorState');
        break;
    }
  });

  // Signal ready
  vscode.postMessage({ type: 'ready' });
})();
  </script>
</body>
</html>`;
  }

  private getStyles(): string {
    return /* css */ `
    * { margin: 0; padding: 0; box-sizing: border-box; }

    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      overflow: hidden;
      height: 100vh;
    }

    .container {
      display: flex;
      flex-direction: column;
      height: 100vh;
    }

    /* ---- Tab Bar ---- */
    .tab-bar {
      display: flex;
      background: var(--vscode-editorGroupHeader-tabsBackground);
      border-bottom: 1px solid var(--vscode-editorGroupHeader-tabsBorder);
      overflow-x: auto;
      flex-shrink: 0;
    }
    .tab-bar::-webkit-scrollbar { height: 3px; }
    .tab-bar::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background); border-radius: 3px; }

    .tab {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 7px 16px;
      cursor: pointer;
      border-bottom: 2px solid transparent;
      white-space: nowrap;
      font-size: 13px;
      color: var(--vscode-tab-inactiveForeground);
      background: var(--vscode-tab-inactiveBackground);
      transition: color 0.12s, background 0.12s, border-color 0.12s;
      user-select: none;
      position: relative;
    }
    .tab:hover {
      background: var(--vscode-tab-hoverBackground);
      color: var(--vscode-tab-hoverForeground);
    }
    .tab.active {
      color: var(--vscode-tab-activeForeground);
      background: var(--vscode-tab-activeBackground);
      border-bottom-color: var(--vscode-focusBorder);
    }
    .tab-label {
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 160px;
    }

    /* ---- Toolbar ---- */
    .toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px;
      background: var(--vscode-editorWidget-background);
      border-bottom: 1px solid var(--vscode-editorWidget-border, var(--vscode-editorGroupHeader-tabsBorder));
      flex-shrink: 0;
      gap: 8px;
    }
    .toolbar-left { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
    .toolbar-right { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }

    .info-badge {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .icon-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      border: none;
      background: transparent;
      color: var(--vscode-icon-foreground, var(--vscode-editor-foreground));
      border-radius: 4px;
      cursor: pointer;
      transition: background 0.1s;
    }
    .icon-btn:hover {
      background: var(--vscode-toolbar-hoverBackground);
    }
    .icon-btn:active {
      background: var(--vscode-toolbar-activeBackground, var(--vscode-toolbar-hoverBackground));
    }

    .zoom-label {
      font-size: 11px;
      min-width: 38px;
      text-align: center;
      color: var(--vscode-descriptionForeground);
      user-select: none;
    }

    .toolbar-sep {
      width: 1px;
      height: 16px;
      background: var(--vscode-editorWidget-border, var(--vscode-editorGroupHeader-tabsBorder));
      margin: 0 4px;
    }

    /* ---- Content ---- */
    .content {
      flex: 1;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
    }

    /* ---- Viewport (zoom/pan area) ---- */
    .viewport {
      width: 100%;
      height: 100%;
      overflow: hidden;
      cursor: grab;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .viewport:active { cursor: grabbing; }

    .checkerboard {
      transform-origin: center center;
      transition: transform 0.15s ease-out;
      background:
        repeating-conic-gradient(
          var(--vscode-editorWidget-background, #2a2a2a) 0% 25%,
          var(--vscode-editor-background, #1e1e1e) 0% 50%
        )
        0 0 / 16px 16px;
      padding: 1px;
      border-radius: 4px;
      box-shadow: 0 2px 16px rgba(0,0,0,0.25);
      line-height: 0;
    }

    .checkerboard img {
      display: block;
      max-width: none;
      image-rendering: auto;
    }

    /* ---- Empty state ---- */
    .empty-state {
      text-align: center;
      padding: 48px 24px;
    }
    .empty-icon {
      margin-bottom: 16px;
      color: var(--vscode-descriptionForeground);
    }
    .empty-title {
      font-size: 16px;
      font-weight: 600;
      margin-bottom: 8px;
      color: var(--vscode-foreground);
    }
    .empty-hint {
      font-size: 13px;
      color: var(--vscode-descriptionForeground);
      line-height: 1.7;
    }
    .empty-hint code {
      background: var(--vscode-textCodeBlock-background);
      padding: 2px 6px;
      border-radius: 3px;
      font-family: var(--vscode-editor-fontFamily);
      font-size: 12px;
      color: var(--vscode-textPreformat-foreground, var(--vscode-editor-foreground));
    }

    /* ---- Loading ---- */
    .loading-state {
      text-align: center;
      padding: 48px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
    }
    .loading-text {
      font-size: 13px;
      color: var(--vscode-descriptionForeground);
    }

    .spinner {
      display: inline-block;
      width: 14px;
      height: 14px;
      border: 2px solid var(--vscode-progressBar-background);
      border-top-color: transparent;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    .spinner.large {
      width: 28px;
      height: 28px;
      border-width: 2.5px;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    /* ---- Error ---- */
    .error-container {
      text-align: center;
      padding: 24px;
      max-width: 90%;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
    .error-icon { color: var(--vscode-errorForeground); }
    .error-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--vscode-errorForeground);
    }
    .error-detail {
      background: var(--vscode-textCodeBlock-background);
      padding: 12px 16px;
      border-radius: 6px;
      font-family: var(--vscode-editor-fontFamily);
      font-size: 12px;
      text-align: left;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-all;
      max-height: 280px;
      overflow-y: auto;
      color: var(--vscode-editor-foreground);
      width: 100%;
      border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
    }
    `;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
}
