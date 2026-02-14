"""
Lumora VSCode Preview Worker
=============================
Persistent Python subprocess that communicates via stdin/stdout JSON.

Protocol:
  Request  → one JSON line on stdin
  Response → one JSON line on stdout

Commands:
  {"cmd": "discover", "file": "/path/to/file.py", "id": "req-1"}
      → Discover Page subclasses with __lumora_preview__ == True
      → Response: {"id": "req-1", "classes": ["ClassName1", ...], "error": null}

  {"cmd": "render", "file": "/path/to/file.py", "classname": "ClassName",
   "scale": 0.5, "id": "req-2"}
      → Render a single class at given scale, return base64 PNG
      → Response: {"id": "req-2", "classname": "...", "image_base64": "...",
                    "width": 1260, "height": 890,
                    "design_width": 2520, "design_height": 1780,
                    "render_ms": 123, "error": null}

  {"cmd": "discover_and_render", "file": "/path/to/file.py",
   "classname": "ClassName", "scale": 0.5, "id": "req-3"}
      → Combined: discover classes + render one in a single round-trip
      → Response: {"id": "req-3", "classes": [...], "classname": "...",
                    "image_base64": "...", ...}

  {"cmd": "shutdown"}
      → Exit the worker

Uses importlib for module loading (no exec).
Old module references are cleaned up on each load to stay in sync.
"""

import sys
import json
import importlib
import importlib.util
import traceback
import base64
import time
from io import BytesIO
from types import ModuleType
from typing import Dict, List, Any

# Cache of loaded modules keyed by file path
_module_cache: Dict[str, ModuleType] = {}
_module_counter = 0


def _load_module(file_path: str) -> ModuleType:
    """Load (or reload) a Python module from file_path using importlib.

    Each call creates a fresh module to ensure classes are in sync
    with the file on disk. Old modules are evicted from sys.modules.
    """
    global _module_counter

    # Clean up previous module for this file
    old_mod = _module_cache.pop(file_path, None)
    if old_mod is not None:
        mod_name = getattr(old_mod, "__name__", None)
        if mod_name and mod_name in sys.modules:
            del sys.modules[mod_name]

    # Generate a unique module name to avoid collisions
    _module_counter += 1
    mod_name = f"_lumora_preview_{_module_counter}"

    spec = importlib.util.spec_from_file_location(mod_name, file_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot create module spec for {file_path}")

    module = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = module

    try:
        spec.loader.exec_module(module)
    except Exception:
        # Clean up on failure
        sys.modules.pop(mod_name, None)
        raise

    _module_cache[file_path] = module
    return module


def _get_cached_module(file_path: str):
    """Return the cached module for a file path, or None."""
    return _module_cache.get(file_path)


def _find_preview_classes(module: ModuleType) -> List[str]:
    """Find all Page subclasses with __lumora_preview__ == True in the module."""
    from lumora.page import Page as BasePage

    classes: List[str] = []
    for name in dir(module):
        if name.startswith("_"):
            continue
        obj = getattr(module, name, None)
        try:
            if (
                isinstance(obj, type)
                and issubclass(obj, BasePage)
                and obj is not BasePage
                and getattr(obj, "__lumora_preview__", False) is True
            ):
                classes.append(name)
        except TypeError:
            pass
    return classes


def _render_class(module: ModuleType, classname: str, scale: float = 0.5) -> dict:
    """Instantiate and render a Page class, return render info dict."""
    cls = getattr(module, classname)
    page = cls()

    design_w = getattr(page, "design_width", 2520)
    design_h = getattr(page, "design_height", 1780)

    t0 = time.monotonic()
    img = page.render(scale=scale)
    render_ms = int((time.monotonic() - t0) * 1000)

    buf = BytesIO()
    img.save(buf, format="PNG", optimize=True)
    buf.seek(0)
    b64 = base64.b64encode(buf.read()).decode("utf-8")

    return {
        "image_base64": b64,
        "width": img.width,
        "height": img.height,
        "design_width": design_w,
        "design_height": design_h,
        "render_ms": render_ms,
    }


def handle_discover(request: dict) -> dict:
    """Discover preview classes in the given file."""
    file_path = request["file"]
    req_id = request.get("id")
    try:
        module = _load_module(file_path)
        classes = _find_preview_classes(module)
        return {"id": req_id, "classes": classes, "error": None}
    except Exception:
        return {"id": req_id, "classes": [], "error": traceback.format_exc()}


def handle_render(request: dict) -> dict:
    """Render a specific class. Reuses cached module if available."""
    file_path = request["file"]
    classname = request["classname"]
    scale = request.get("scale", 0.5)
    req_id = request.get("id")

    try:
        # Reuse cached module — discover already loaded it
        module = _get_cached_module(file_path)
        if module is None:
            module = _load_module(file_path)

        classes = _find_preview_classes(module)

        if classname not in classes:
            return {
                "id": req_id,
                "classname": classname,
                "image_base64": "",
                "width": 0, "height": 0,
                "design_width": 0, "design_height": 0,
                "render_ms": 0,
                "error": f"Class '{classname}' not found or does not have __lumora_preview__ = True",
            }

        info = _render_class(module, classname, scale)
        return {"id": req_id, "classname": classname, "error": None, **info}
    except Exception:
        return {
            "id": req_id, "classname": classname,
            "image_base64": "", "width": 0, "height": 0,
            "design_width": 0, "design_height": 0, "render_ms": 0,
            "error": traceback.format_exc(),
        }


def handle_discover_and_render(request: dict) -> dict:
    """Combined discover + render in a single round-trip."""
    file_path = request["file"]
    classname = request.get("classname")
    scale = request.get("scale", 0.5)
    req_id = request.get("id")

    try:
        module = _load_module(file_path)
        classes = _find_preview_classes(module)

        result = {"id": req_id, "classes": classes, "error": None}

        # Pick which class to render
        target = classname if (classname and classname in classes) else (classes[0] if classes else None)

        if target:
            info = _render_class(module, target, scale)
            result.update({"classname": target, **info})
        else:
            result.update({
                "classname": None,
                "image_base64": "", "width": 0, "height": 0,
                "design_width": 0, "design_height": 0, "render_ms": 0,
            })

        return result
    except Exception:
        return {
            "id": req_id, "classes": [], "classname": classname,
            "image_base64": "", "width": 0, "height": 0,
            "design_width": 0, "design_height": 0, "render_ms": 0,
            "error": traceback.format_exc(),
        }


def _respond(data: dict) -> None:
    """Write a JSON response line to stdout."""
    sys.stdout.write(json.dumps(data) + "\n")
    sys.stdout.flush()


def main():
    """Main loop: read JSON commands from stdin, write JSON responses to stdout."""
    _respond({"status": "ready"})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            request = json.loads(line)
        except json.JSONDecodeError as e:
            _respond({"error": f"Invalid JSON: {e}"})
            continue

        cmd = request.get("cmd", "")

        if cmd == "discover":
            _respond(handle_discover(request))
        elif cmd == "render":
            _respond(handle_render(request))
        elif cmd == "discover_and_render":
            _respond(handle_discover_and_render(request))
        elif cmd == "shutdown":
            break
        else:
            _respond({"id": request.get("id"), "error": f"Unknown command: {cmd}"})


if __name__ == "__main__":
    main()
