#!/usr/bin/env python3
"""
AfterShock build script - minification only.
Creative Computational Architecture - Caglar Celik Architects (CCA). MIT License.

Usage:
  python3 build.py          -> builds into ./dist/
  python3 build.py --clean  -> removes ./dist/
"""

import re
import sys
import shutil
import hashlib
import time
from pathlib import Path

try:
    import jsmin
except ImportError:
    print("jsmin not found. Install with: pip3 install jsmin")
    sys.exit(1)

PROJECT_DIR = Path(__file__).parent
DIST_DIR = PROJECT_DIR / "dist"

BANNER_JS = """/**
 * AfterShock - 3D earthquake simulation & structural assessment for architects.
 * Creative Computational Architecture - Caglar Celik Architects (CCA)
 * MIT License - see LICENSE.
 * BUILD: {build_hash} | {build_time}
 */
"""
BANNER_CSS = "/* AfterShock - CCA - MIT License. Build: {build_hash} */\n"


def clean():
    if DIST_DIR.exists():
        shutil.rmtree(DIST_DIR)
        print("dist/ removed")
    else:
        print("dist/ does not exist")


def minify_css(source: str) -> str:
    """CSS minification that protects spaces inside calc()/min()/max()/clamp()/env().

    Those functions require spaces around + and - operators; a naive
    whitespace strip produces invalid CSS (e.g. calc(100%+16px)).
    """
    source = re.sub(r'/\*[\s\S]*?\*/', '', source)
    source = re.sub(r'\s+', ' ', source)

    _fn_id = 0
    _fn_map = {}

    def _protect_fn(match):
        nonlocal _fn_id
        _fn_id += 1
        key = f'__CSSFN{_fn_id}__'
        _fn_map[key] = match.group(0)
        return key

    prev = None
    while prev != source:
        prev = source
        source = re.sub(
            r'(calc|min|max|clamp|env)\(([^()]*(?:\([^()]*\))*[^()]*)\)',
            _protect_fn, source
        )

    source = re.sub(r'\s*([{}:;,>~+])\s*', r'\1', source)
    source = re.sub(r';}', '}', source)
    for key, val in _fn_map.items():
        source = source.replace(key, val)
    return source.strip()


def build():
    build_time = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())
    build_hash = hashlib.sha256(str(time.time()).encode()).hexdigest()[:12]

    print(f"AfterShock build starting... hash={build_hash}")

    if DIST_DIR.exists():
        shutil.rmtree(DIST_DIR)
    DIST_DIR.mkdir()

    # Keep JavaScript verbatim so template literals preserve their displayed spacing.
    app_js = (PROJECT_DIR / "app.js").read_text(encoding="utf-8")
    final_js = BANNER_JS.format(build_hash=build_hash, build_time=build_time) + app_js
    (DIST_DIR / "app.js").write_text(final_js, encoding="utf-8")
    print(f"app.js    {len(app_js):,} -> {len(final_js):,} bytes (verbatim)")

    css = (PROJECT_DIR / "style.css").read_text(encoding="utf-8")
    final_css = BANNER_CSS.format(build_hash=build_hash) + minify_css(css)
    (DIST_DIR / "style.css").write_text(final_css, encoding="utf-8")
    print(f"style.css {len(css):,} -> {len(final_css):,} bytes")

    html = (PROJECT_DIR / "index.html").read_text(encoding="utf-8")
    html = re.sub(r'style\.css\?v=[^"]+', f'style.css?v={build_hash}', html)
    html = re.sub(r'app\.js\?v=[^"]+', f'app.js?v={build_hash}', html)
    (DIST_DIR / "index.html").write_text(html, encoding="utf-8")
    print("index.html cache-bust updated")

    # Self-hosted typefaces. style.css references these by relative path, so
    # a dist/ without them silently falls back to system fonts.
    fonts_src = PROJECT_DIR / "fonts"
    if fonts_src.is_dir():
        shutil.copytree(fonts_src, DIST_DIR / "fonts")
        count = len(list((DIST_DIR / "fonts").glob("*.woff2")))
        print(f"fonts/    {count} woff2 files copied")
    else:
        print("fonts/    not found - build will fall back to system fonts")

    for module_dir in ("engine", "research", "workers", "study"):
        shutil.copytree(PROJECT_DIR / module_dir, DIST_DIR / module_dir,
                        ignore=shutil.ignore_patterns("*.py", "__pycache__", "*.md"))
    print("Build complete -> dist/")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--clean":
        clean()
    else:
        build()
