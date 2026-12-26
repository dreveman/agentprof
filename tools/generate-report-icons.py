#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Cut the UI's icon font down to the icons that reports use.

Add icons to icons.txt and run this again. Needs `pip install fonttools brotli`
and a checkout with UI dependencies (`python3 tools/perfetto check-ui`)."""
from pathlib import Path
import string

from fontTools import subset

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "third_party/overlays/perfetto/ui/src/agentprof_report"
FONT = ROOT / "third_party/src/perfetto/buildtools/typefaces/MaterialSymbolsOutlined.woff2"

icons = (REPORT / "icons.txt").read_text().split()
# Icons are ligatures of their names. Without layout closure, only the listed
# ones are kept; otherwise the letters alone would bring all of them back.
options = subset.Options(flavor="woff2", layout_closure=False, layout_features=["*"])
font = subset.load_font(str(FONT), options)
missing = set(icons) - set(font.getGlyphOrder())
if missing:
    raise SystemExit(f"Not in the icon font: {', '.join(sorted(missing))}")
subsetter = subset.Subsetter(options)
subsetter.populate(glyphs=icons, text=string.ascii_lowercase + string.digits + "_")
subsetter.subset(font)
subset.save_font(font, str(REPORT / "icons.woff2"), options)
