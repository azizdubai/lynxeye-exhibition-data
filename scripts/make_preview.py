#!/usr/bin/env python3
"""Bundle src/ into one self-contained preview HTML with fictional sample data."""
import pathlib
root = pathlib.Path(__file__).resolve().parent.parent
src = root / "src"
out = root.parent / "files" / "LYNXEYE-EXHIBITION-DATA-preview.html"
html = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>LYNXEYE EXHIBITION DATA — Preview (sample data)</title>
<style>{(src/'styles.css').read_text()}</style></head>
<body><div id="app"></div>
<script>window.__LYNX_DEMO__=true;</script>
<script>{(src/'core.js').read_text()}</script>
<script>{(src/'app.js').read_text()}</script>
</body></html>"""
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(html)
print("wrote", out, len(html), "bytes")
