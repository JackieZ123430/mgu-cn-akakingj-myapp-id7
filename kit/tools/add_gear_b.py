#!/usr/bin/env python3
"""add_gear_b.py - an electric car's B in the gear atlas (kit/runtime/fonts/gear.json), made from its own glyphs, for a
machine without the font (Ubuntu): the upper bowl the P's (a few rows out of the middle of its bowl), the lower the D's
(rows out of its straight middle), the two bars meeting at the waist a little above the middle - the strokes are the
font's own. Placed in a free spot of each size's atlas, so no glyph moves; the file gets a cacheKey, so the renderer
(which shares atlases between apps by family, size and cacheKey) does not keep using an older one without the B.
A rebake with the font (kit/tools/bake_fonts.py, GEAR has the B) draws it from the font instead.

    python3 kit/tools/add_gear_b.py
"""
import base64
import json
import os
import zlib

import numpy as np

PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'runtime', 'fonts', 'gear.json')
CACHE_KEY = 'gearB1'
B, D, P = str(ord('B')), str(ord('D')), str(ord('P'))


def runs(g, frac):
    """the rows where a column (frac of the width) goes in and out of the ink"""
    col, out, was = g[:, int(g.shape[1] * frac)] > 127, [], False
    for i, v in enumerate(col):
        if v != was:
            out.append(i)
            was = v
    return out


def without(g, centre, k, keep_foot):
    """g with k rows taken out round row `centre`, the height kept: the part above moved down (keep_foot) or the part
    below moved up"""
    a = int(round(centre - k / 2))
    rest = np.concatenate([g[:a], g[a + k:]])
    out = np.zeros_like(g)
    if keep_foot:
        out[k:] = rest
    else:
        out[:g.shape[0] - k] = rest
    return out


def make_b(d, p, waist=0.385):
    h, w = max(d.shape[0], p.shape[0]), d.shape[1]
    dd = np.zeros((h, w), np.uint8)
    dd[:d.shape[0], :d.shape[1]] = d
    pp = np.zeros((h, w), np.uint8)
    pp[:p.shape[0], :p.shape[1]] = p
    rd, rp = runs(d, 0.6), runs(p, 0.6)      # D: its top bar, its bottom bar; P: its top bar, its bowl's foot
    if len(rd) < 4 or len(rp) < 4:
        raise SystemExit('the D or the P is not as expected')
    ws = int(round(rd[0] + waist * (rd[3] - rd[0])))   # where the waist's bar starts
    lower = without(dd, (rd[1] + rd[2]) / 2, ws - rd[0], True)
    upper = without(pp, (rp[1] + rp[2]) / 2, rp[2] - ws, False)
    upper[ws + (rp[3] - rp[2]) + 2:] = 0     # the P's stem ends at the waist: the D's goes on down
    return np.maximum(lower, upper)


def free_spot(used, w, h):
    H, W = used.shape
    for y in range(0, H - h + 1):
        band = used[y:y + h].any(axis=0)
        run = 0
        for x in range(W):
            run = 0 if band[x] else run + 1
            if run >= w + 2:
                return x - w, y
    return None


def main():
    j = json.load(open(PATH, encoding='utf-8'))
    for s in j['sizes']:
        if B in s['glyphs']:
            continue
        W, H = s['atlasW'], s['atlasH']
        a = np.frombuffer(zlib.decompress(base64.b64decode(s['alpha'])), np.uint8).reshape(H, W).copy()
        cell = lambda c: a[s['glyphs'][c][1]:s['glyphs'][c][1] + s['glyphs'][c][3], s['glyphs'][c][0]:s['glyphs'][c][0] + s['glyphs'][c][2]]
        b = make_b(cell(D), cell(P))
        bh, bw = b.shape
        used = a > 0
        for g in s['glyphs'].values():
            used[max(0, g[1] - 1):g[1] + g[3] + 1, max(0, g[0] - 1):g[0] + g[2] + 1] = True
        at = free_spot(used, bw, bh)
        if at is None:                      # (none: a row more under the atlas)
            a = np.vstack([a, np.zeros((bh + 1, W), np.uint8)])
            at = (0, H + 1)
            s['atlasH'] = H = a.shape[0]
        x, y = at
        a[y:y + bh, x:x + bw] = b
        g = s['glyphs'][D]
        s['glyphs'][B] = [x, y, bw, bh, g[4], g[5], g[6]]
        s['alpha'] = base64.b64encode(zlib.compress(a.tobytes(), 9)).decode()
        print('gear %d: B at %d,%d (%dx%d)' % (s['size'], x, y, bw, bh))
    j['cacheKey'] = CACHE_KEY
    with open(PATH, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(j, f, separators=(',', ':'))


if __name__ == '__main__':
    main()
