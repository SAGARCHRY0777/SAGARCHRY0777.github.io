#!/usr/bin/env python3
"""
build_artifact.py
=================
Flattens the multi-file site into ONE self-contained HTML file:

  dist/standalone.html   a complete document — open it straight off disk,
                         e-mail it, or drop it anywhere. No server needed.

    python scripts/build_artifact.py

The stylesheets and modules are the ones index.html loads, in the order it
loads them, so a new file cannot be left out. ES-module imports are resolved
by concatenating the modules in dependency order and stripping the
import/export keywords. Each module runs inside its own function and hands
back only its exports, so private names (style.js and theme.js both have a
KEY) cannot clash; two modules exporting the same name is checked below.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent
DIST = ROOT / "dist"

CSS_RE = re.compile(r'<link rel="stylesheet" href="css/([\w-]+)\.css">')
SCRIPT_RE = re.compile(r'\s*<script type="module" src="js/([\w-]+)\.js"></script>')
DEP_RE = re.compile(r"""from\s*['"]\./([\w-]+)\.js['"]""")

# handles both single-line and multi-line `import { a, b } from './x.js';`
IMPORT_RE = re.compile(
    r'^[ \t]*import\s+[\w*{}\s,$]+?\s*from\s*["\'][^"\']+["\'];?[ \t]*\n',
    re.M,
)
EXPORT_RE = re.compile(r"^\s*export\s+(?=(const|let|var|function|class|async))", re.M)
EXPORT_NAME_RE = re.compile(
    r"^\s*export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)", re.M)


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def js_order(entries: list[str]) -> list[str]:
    """Every module the page loads, each after the modules it imports: the
    order a browser runs them in."""
    order: list[str] = []

    def visit(name: str) -> None:
        if name in order:
            return
        for dep in DEP_RE.findall(read(ROOT / "js" / f"{name}.js")):
            visit(dep)
        order.append(name)

    for name in entries:
        visit(name)
    return order


def flatten_js(names: list[str]) -> str:
    chunks = []
    declared: dict[str, str] = {}

    for name in names:
        src = read(ROOT / "js" / f"{name}.js")
        exports = EXPORT_NAME_RE.findall(src)

        # what a missing module looks like at run time is a ReferenceError
        for group in re.findall(r"import\s*\{([^}]*)\}\s*from", src):
            for sym in filter(None, (s.strip() for s in group.split(","))):
                if sym not in declared:
                    sys.exit(f"{name}.js imports '{sym}', which no earlier module exports")

        src = IMPORT_RE.sub("", src)
        src = EXPORT_RE.sub("", src)

        # guard against two modules exporting the same name
        for sym in exports:
            if sym in declared:
                sys.exit(f"name collision: '{sym}' exported by "
                         f"{declared[sym]}.js and {name}.js — rename one before inlining")
            declared[sym] = name

        names_out = ", ".join(exports)
        chunks.append(f"/* ---- {name}.js ---- */\n"
                      f"const {{ {names_out} }} = (() => {{\n{src.strip()}\n"
                      f"return {{ {names_out} }};\n}})();\n")

    return "\n".join(chunks)


def flatten_css(names: list[str]) -> str:
    return "\n".join(
        f"/* ---- {n}.css ---- */\n{read(ROOT / 'css' / f'{n}.css').strip()}"
        for n in names
    )


def main() -> None:
    html = read(ROOT / "index.html")
    css_names = CSS_RE.findall(html)
    js_names = js_order(SCRIPT_RE.findall(html))
    css = flatten_css(css_names)
    js = flatten_js(js_names)

    # --- swap the linked css/js for inline blocks --------------------------
    # one inline module where the first module script was; the others go
    html = re.sub(r'\s*<link rel="stylesheet" href="css/[^"]+">', "", html)
    first = SCRIPT_RE.search(html)
    html = (html[:first.start()] + f'\n<script type="module">\n{js}\n</script>'
            + SCRIPT_RE.sub("", html[first.end():]))
    head_close = html.index("</head>")
    html = html[:head_close] + f"<style>\n{css}\n</style>\n" + html[head_close:]

    # assets that only exist once the folder is deployed
    html = re.sub(r'\s*<link rel="icon"[^>]*>', "", html)
    html = re.sub(r'\s*<link rel="manifest"[^>]*>', "", html)

    DIST.mkdir(exist_ok=True)
    (DIST / "standalone.html").write_text(html, encoding="utf-8")

    kb = lambda p: f"{p.stat().st_size / 1024:.0f} KB"
    print(f"dist/standalone.html  {kb(DIST / 'standalone.html')}")
    print(f"{len(js_names)} modules, {len(css_names)} stylesheets inlined")


if __name__ == "__main__":
    main()
