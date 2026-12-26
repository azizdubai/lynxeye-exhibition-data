#!/usr/bin/env python3
"""Generate src-tauri/icons/icon.png (1024x1024) using only the stdlib.

The app icon is generated in CI because the source snapshot is text-only;
this keeps a real binary PNG out of the repository while still producing
a proper navy/gold LYNXEYE icon for `npx tauri icon`.
Design: deep-navy rounded square, gold ring (the "eye"), gold pupil,
and a bold gold "L" beneath the ring.
"""
import struct
import zlib
import os
import sys

SIZE = 1024
NAVY = (13, 27, 62, 255)      # #0D1B3E
NAVY2 = (20, 42, 92, 255)     # gradient end
GOLD = (212, 175, 55, 255)    # #D4AF37
WHITE = (255, 255, 255, 255)
TRANSPARENT = (0, 0, 0, 0)


def rounded_rect(x, y, w, h, r):
    """Return True if point (x,y) is inside rounded rect (0,0,w,h) radius r."""
    if x < 0 or y < 0 or x >= w or y >= h:
        return False
    cx = min(max(x, r), w - r - 1)
    cy = min(max(y, r), h - r - 1)
    dx, dy = x - cx, y - cy
    return dx * dx + dy * dy <= r * r


def pixel(x, y):
    # Background rounded square with subtle vertical gradient
    if not rounded_rect(x, y, SIZE, SIZE, 190):
        return TRANSPARENT
    t = y / SIZE
    bg = tuple(int(NAVY[i] + (NAVY2[i] - NAVY[i]) * t) for i in range(3)) + (255,)

    # Gold ring (eye outline), centre upper area
    cx, cy, r_out, r_in = SIZE // 2, 400, 250, 196
    d2 = (x - cx) ** 2 + (y - cy) ** 2
    if r_in * r_in <= d2 <= r_out * r_out:
        return GOLD
    # Pupil
    if d2 <= 92 * 92:
        return GOLD
    # Pupil highlight
    if (x - (cx - 34)) ** 2 + (y - (cy - 34)) ** 2 <= 26 * 26:
        return WHITE

    # Bold "L": vertical bar + foot, below the ring
    lx, ly, lw, lh, bar = 412, 700, 200, 220, 62
    if lx <= x < lx + bar and ly <= y < ly + lh:
        return GOLD
    if lx <= x < lx + lw and ly + lh - bar <= y < ly + lh:
        return GOLD

    return bg


def write_png(path):
    raw = bytearray()
    for y in range(SIZE):
        raw.append(0)  # filter: none
        for x in range(SIZE):
            raw.extend(pixel(x, y))

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        c += struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        return c

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(png)
    print(f"Wrote {path} ({len(png)} bytes, {SIZE}x{SIZE})")


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(__file__), "..", "src-tauri", "icons", "icon.png")
    write_png(os.path.normpath(out))
