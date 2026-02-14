<p align="center">
  <img src="assets/icon.png" alt="Lumora Preview" width="128" height="128">
</p>

<h1 align="center">Lumora Preview — VSCode Extension</h1>

<p align="center">
  Live preview for <a href="https://github.com/krypton-byte/lumora">Lumora</a> <code>Page</code> classes directly inside VS Code.<br>
  See your slides and documents update in real-time as you type.
</p>

## Features

<p align="center">
  <img src="assets/screenshot1.png" alt="Lumora Preview in action" width="800">
</p>

<p align="center">
  <img src="assets/screenshot2.png" alt="Lumora Preview UI" width="800">
</p>

- **Auto-detection** — files starting with `# @lumora-file-preview` are automatically recognized
- **Tabbed preview** — each `Page` subclass with `__lumora_preview__ = True` gets its own tab
- **Lazy rendering** — only the focused tab is rendered (fast, no wasted work)
- **Live reload** — preview updates automatically on every edit (800ms debounce) and on save
- **Zoom & pan** — scroll to zoom, drag to pan, double-click to fit, keyboard shortcuts
- **Checkerboard background** — transparent areas are clearly visible
- **Render info** — design dimensions, rendered dimensions, and render time shown in toolbar
- **Status bar** — shows current render state (idle / rendering / done / error)
- **Auto-restart** — Python worker automatically restarts if it crashes
- **No flicker** — webview uses `postMessage` for incremental updates, no full reload
- **Theme-aware** — all colors follow your VS Code color theme (dark, light, high-contrast)
- **Native Python** — uses your project's `.venv` Python runtime and `importlib` (no `exec`, no pyscript)

## Quick Start

### 1. Mark your file

Add `# @lumora-file-preview` as the **first line** of your Python file:

```python
# @lumora-file-preview
from lumora.page import Page, preview
from lumora.layout import Container, TextWidget
from lumora.config import RGBColor, Alignment
from lumora.font import TextStyle, FontWeight


@preview
class CoverSlide(Page):
    design_width = 1920
    design_height = 1080

    def build(self):
        title_style = TextStyle(
            font_family="inter",
            font_size=120,
            font_weight=FontWeight.BOLD,
            paint=RGBColor(255, 255, 255),
        )
        return Container(
            width=self.design_width,
            height=self.design_height,
            background=RGBColor(30, 30, 60),
            alignment=Alignment.CENTER,
            child=TextWidget("Hello, World!", style=title_style),
        )


@preview
class ContentSlide(Page):
    design_width = 1920
    design_height = 1080

    def build(self):
        return Container(
            width=self.design_width,
            height=self.design_height,
            background=RGBColor(245, 245, 245),
            alignment=Alignment.CENTER,
            child=TextWidget("Content goes here", style=TextStyle(
                font_family="inter", font_size=60, paint=RGBColor(33, 33, 33),
            )),
        )
```

### 2. Open preview

Any of these will work:

| Method | Action |
|--------|--------|
| **Auto** | Just open/switch to a file with the marker — preview opens automatically |
| **Button** | Click the preview icon (👁) in the editor title bar (top-right) |
| **Command Palette** | `Ctrl+Shift+P` → "Lumora: Open Preview" |
| **Keyboard** | `Ctrl+Shift+L` |

### 3. Edit and see

- Edit your code → preview updates after 800ms
- Save the file → preview updates immediately
- Click tabs to switch between `Page` classes
- Add/remove `@preview` classes → tabs sync automatically

## Preview Controls

### Zoom & Pan

| Action | Control |
|--------|---------|
| Zoom in | Scroll up / `Ctrl+=` |
| Zoom out | Scroll down / `Ctrl+-` |
| Fit to view | Double-click / `Ctrl+0` / Fit button |
| Pan | Click + drag |

### Toolbar

- **Info badge** (left) — shows `design_width×design_height` · `rendered_width×rendered_height` · `render_ms`
- **Zoom controls** (right) — `-` `100%` `+` buttons with current zoom percentage
- **Fit button** — reset zoom/pan to fit the image in the viewport
- **Refresh button** — force re-render (`Ctrl+Shift+R`)

### Status Bar

The status bar (bottom-right) shows the Lumora worker state:

| Icon | Meaning |
|------|---------|
| 👁 Lumora | Idle, ready |
| ↻ Lumora | Currently rendering |
| ✓ Lumora | Last render succeeded (shows class name + time) |
| ⚠ Lumora | Error occurred |

## How It Works

1. The extension spawns a **persistent Python subprocess** (worker) using your project's `.venv/bin/python`
2. When you edit a file with the `# @lumora-file-preview` marker, the extension sends a JSON command to the worker
3. The worker uses **`importlib`** to load your file as a module (no `exec`) and finds all `Page` subclasses with `__lumora_preview__ = True`
4. It renders the active tab's class at **0.5× scale** (fast preview) and returns a base64 PNG
5. The webview displays the image with zoom/pan controls
6. Old modules are **evicted from `sys.modules`** on each reload to stay in sync with your code

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `lumora.pythonPath` | `""` | Path to Python executable. Leave empty to auto-detect `.venv/bin/python` or `venv/bin/python` from workspace folders. Falls back to `python3`. |

## Keyboard Shortcuts

| Shortcut | Command | When |
|----------|---------|------|
| `Ctrl+Shift+L` | Open Preview | In a lumora preview file |
| `Ctrl+Shift+R` | Refresh Preview | In a lumora preview file |

## Requirements

- **Python 3.10+** with `lumora` installed in the project's virtual environment
- Files must start with `# @lumora-file-preview` to be recognized
- Preview classes must be `Page` subclasses with `__lumora_preview__ = True` (or decorated with `@preview`)
