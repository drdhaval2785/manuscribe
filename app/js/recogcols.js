'use strict';
/* Recognition in the browser: lines found as boxes, by a detector that gives every line of a page a rectangle (NDL
   古典籍OCR-Lite's RTMDet: a pack's segmenter of `kind` "rtmdet-lines"), put in reading order and made into lines as
   Manuscribe reads them, as the reference does it (manuscript_ocr's msocr/columns.py). A column of a vertical page
   (taller than wide) becomes a line whose baseline runs down its middle, so that the cutter (RecogRead.cutLine) turns
   it a quarter anticlockwise, its top to the left and its right edge to the top, which is how NDL's recogniser takes a
   column. Checked against the reference's page fixtures by tests/t-recog-adapted.js. Uses ME.RecogImage.

   detectorImage(page, prep)   -> {planes: [R, G, B] (S x S each), m}: the page padded with black to a square of side
                                  m (at its bottom and right), resized to prep.size (PIL, the filter prep.resize)
   detectorInput(page, prep)   -> {x: Float32Array of 3 x S x S, m}: the planes in prep.channels order (BGR), less
                                  prep.mean, over prep.std, in float32 (as NDL's rtmdet.py)
   found(dets, m, prep)        dets: the detector's output (n x 5: x0, y0, x1, y1 in the square, score) ->
                                  [[x0, y0, x1, y1, score]] in page px: those scoring over prep.threshold, each made
                                  prep.grow of its height longer at its top and bottom (NDL's 2 %), truncated to whole
                                  px; a box under a px wide or high is dropped
   ranks(boxes, rtl)           NDL's reading order: the rank of each box (rtl: blocks side by side read from the
                                  right, for a page written right to left)
   order(boxes)                the boxes in reading order; of two that follow one another and overlap by over 0.9 of
                                  the smaller, the one of the higher score (to three places) kept
   line(box, w, h)             -> {baseline, outline, band: [above, below], vertical} or null: the box, kept to the
                                  page, as a column read downwards or a row read rightwards, its band chosen so that
                                  the cut copies the box's pixels exactly

   A codex's lines from Manuscribe's own segmenter (a pack whose segmenter's `order` is "xycut": the Latin pack), as
   the reference's columns.py has them: its pieces (RecogVector.vectorize) in reading order by the same XY-cut, not by
   the row finder made for pothis, which runs a codex's columns into one row.
   pieceBand(piece)            -> [above, below] from its outline
   splitGutters(pieces, bands, g, w, h)   the pieces cut where they cross a gutter between columns -> {pieces, bands}
   pieceRows(pieces, g, w, h, rtl)   -> [{baseline, outline, band}]: in reading order, pieces carrying on one
                                  another's baseline joined (each row still cut from left to right as it lies)
   interp(x, xp, fp), percentile(values, q)   numpy's

   The reading order is NDL's, ported from ndlkotenocr-lite (src/reading_order/xy_cut/block_xy_cut.py and
   order/reorder.py), © National Diet Library, Japan, released under CC BY 4.0 (https://github.com/ndl-lab/
   ndlkotenocr-lite), as it runs in Kotenseki-Lite, whose every box is a main-text line: the boxes are drawn on a grid
   of 100·√n cells across the shorter side of the page; the grid is cut recursively where its rows or columns are
   emptiest (an XY-cut); each box goes to the leaf it overlaps most (by NDL's own measure, kept as it is); a leaf of
   mostly vertical lines is read from right to left, else from top to bottom, and the parts of a block cut side by side
   from right to left where its lines are vertical, or where the script is written from right to left (`order`
   xycut-rl: Arabic, Hebrew, Syriac). */
(window.ME.recogModule = window.ME.recogModule || function (f) { (window.ME.recogSources = window.ME.recogSources || []).push(f); f(window.ME); })(function (ME) {
  function detectorImage(page, prep) {
    const R = ME.RecogImage, { width: w, height: h, channels: ch } = page, m = Math.max(w, h), S = prep.size;
    const planes = [];
    for (let c = 0; c < 3; c++) {
      const sq = new Uint8Array(m * m);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sq[y * m + x] = page.data[(y * w + x) * ch + (ch === 1 ? 0 : c)];
      planes.push(R.resize(sq, m, m, S, S, prep.resize || 'bilinear'));
    }
    return { planes, m };
  }

  function detectorInput(page, prep) {
    const { planes, m } = detectorImage(page, prep), S = prep.size, n = S * S;
    const order = prep.channels === 'BGR' ? [2, 1, 0] : [0, 1, 2];
    const x = new Float32Array(3 * n);
    for (let c = 0; c < 3; c++) {
      const p = planes[order[c]], mean = Math.fround(prep.mean[c]), std = Math.fround(prep.std[c]);
      for (let i = 0; i < n; i++) x[c * n + i] = Math.fround(Math.fround(p[i] - mean) / std);
    }
    return { x, m };
  }

  function found(dets, m, prep) {
    const S = prep.size, grow = prep.grow || 0, out = [];
    for (let i = 0; i + 5 <= dets.length; i += 5) {
      const score = dets[i + 4];
      if (!(score > prep.threshold)) continue;
      const x0 = dets[i] / S * m, y0 = dets[i + 1] / S * m, x1 = dets[i + 2] / S * m, y1 = dets[i + 3] / S * m;
      const dh = (y1 - y0) * grow;
      const b = [Math.trunc(x0), Math.trunc(y0 - dh), Math.trunc(x1), Math.trunc(y1 + dh)];
      if (b[2] - b[0] < 1 || b[3] - b[1] < 1) continue;
      out.push(b.concat([score]));
    }
    return out;
  }

  /* ---------- NDL's reading order (CC BY 4.0, see above) ---------- */

  // numpy's floor division of two doubles (npy_divmod), on which NDL's grid rests
  function floorDiv(a, b) {
    if (!b) return a / b;
    const mod = a % b;
    let div = (a - mod) / b;
    if (mod && (b < 0) !== (mod < 0)) div -= 1;
    if (div) { let f = Math.floor(div); if (div - f > 0.5) f += 1; return f; }
    return 0;
  }

  // the longest run of the histogram's least value -> [start, end, value]: -least/most, or 0 where all are 0; a
  // histogram of one cell gives its count, as NDL's does
  function minSpan(hist) {
    if (hist.length === 1) return [0, 1, hist[0]];
    let lo = Infinity, hi = -Infinity;
    for (const v of hist) { if (v < lo) lo = v; if (v > hi) hi = v; }
    let best = -1, bs = 0, be = 0, start = -1;
    for (let i = 0; i <= hist.length; i++) {
      const on = i < hist.length && hist[i] === lo;
      if (on && start < 0) start = i;
      if (!on && start >= 0) { if (i - start > best) { best = i - start; bs = start; be = i; } start = -1; }
    }
    return [bs, be, 0 < hi ? -lo / hi : 0];
  }

  function cut(T, node) {
    const { x0, y0, x1, y1 } = node;
    const xh = new Array(x1 - x0).fill(0), yh = new Array(y1 - y0).fill(0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = T.t[y * T.w + x]; xh[x - x0] += v; yh[y - y0] += v; }
    let [xb, xe, xv] = minSpan(xh), [yb, ye, yv] = minSpan(yh);
    xb += x0; xe += x0; yb += y0; ye += y0;
    if (x0 === xb && x1 === xe && y0 === yb && y1 === ye) return;
    if (yv < xv) split(T, node, 'x', xb, xe);
    else if (xv < yv) split(T, node, 'y', yb, ye);
    else if ((xe - xb) < (ye - yb)) split(T, node, 'y', yb, ye);
    else split(T, node, 'x', xb, xe);
  }

  function split(T, parent, axis, a, b) {
    for (const [lo, hi] of [[null, a], [a, b], [b, null]]) {
      let { x0, y0, x1, y1 } = parent;
      if (axis === 'x') { x0 = lo === null ? x0 : lo; x1 = hi === null ? x1 : hi; } else { y0 = lo === null ? y0 : lo; y1 = hi === null ? y1 : hi; }
      if (!(x0 < x1 && y0 < y1) || (x0 === parent.x0 && y0 === parent.y0 && x1 === parent.x1 && y1 === parent.y1)) continue;
      const child = node(x0, y0, x1, y1);
      parent.children.push(child);
      cut(T, child);
    }
  }

  const node = (x0, y0, x1, y1) => ({ x0, y0, x1, y1, children: [], lines: [], n: 0, nv: 0 });
  const vertical = (nd) => nd.n < nd.nv * 2;
  const xSplit = (nd) => nd.children.every((c) => c.y0 === nd.y0 && c.y1 === nd.y1);

  // NDL's normalize_bboxes (scale 1): the boxes on the grid
  function grid(boxes) {
    const g = 100 * Math.sqrt(boxes.length);
    const b = boxes.map((x) => [x[0], x[1], x[0] < x[2] ? x[2] : x[0], x[1] < x[3] ? x[3] : x[1]]);
    const xMin = Math.min(...b.map((x) => x[0])), yMin = Math.min(...b.map((x) => x[1]));
    const wPage = Math.max(...b.map((x) => x[2])) - xMin, hPage = Math.max(...b.map((x) => x[3])) - yMin;
    const xg = wPage < hPage ? g : g * (wPage / hPage), yg = hPage < wPage ? g : g * (hPage / wPage);
    return b.map((x) => [floorDiv((x[0] - xMin) * xg, wPage), floorDiv((x[1] - yMin) * yg, hPage), floorDiv((x[2] - xMin) * xg, wPage), floorDiv((x[3] - yMin) * yg, hPage)].map((v) => Math.max(0, Math.trunc(v))));
  }

  // NDL's calc_iou, as it is (its areas reach from one box's corner to the other's): NaN where it divides 0 by 0
  function overlap(a, l) {
    const inter = Math.max(0, Math.min(a[2], l[2]) - Math.max(a[0], l[0]) + 1) * Math.max(0, Math.min(a[3], l[3]) - Math.max(a[1], l[1]) + 1);
    const u = (a[2] - l[0] + 1) * (a[3] - l[1] + 1) + (l[2] - a[0] + 1) * (l[3] - a[1] + 1) - inter;
    return inter / u;
  }

  function leaves(nd, out) {
    if (!nd.children.length) out.push(nd);
    for (const c of nd.children) leaves(c, out);
    return out;
  }

  // rtl: a page written from right to left (`order` xycut-rl): the blocks side by side read from the right, as NDL
  // reads a page's columns
  function sortNode(nd, b, rtl) {
    if (nd.lines.length) {
      const idx = nd.lines;
      nd.n = idx.length;
      nd.nv = idx.filter((i) => b[i][2] - b[i][0] < b[i][3] - b[i][1]).length;
      if (idx.length > 1) {
        const v = vertical(nd);
        const perm = idx.map((_, k) => k).sort((p, q) => {
          const P = b[idx[p]], Q = b[idx[q]];
          return v ? (Q[0] - P[0]) || (P[1] - Q[1]) : (P[1] - Q[1]) || (P[0] - Q[0]);
        });
        nd.lines = perm.map((k) => idx[k]);
      }
    } else {
      for (const c of nd.children) { const [n, nv] = sortNode(c, b, rtl); nd.n += n; nd.nv += nv; }
      if (xSplit(nd) && (vertical(nd) || rtl)) nd.children.reverse();
    }
    return [nd.n, nd.nv];
  }

  function rank(nd, ranks, r) {
    for (const i of nd.lines) ranks[i] = r++;
    for (const c of nd.children) r = rank(c, ranks, r);
    return r;
  }

  function ranks(boxes, rtl) {
    if (!boxes.length) return [];
    const b = grid(boxes);
    const W = Math.max(...b.map((x) => x[2])) + 1, H = Math.max(...b.map((x) => x[3])) + 1;
    const T = { t: new Int32Array(W * H), w: W };
    for (const [x0, y0, x1, y1] of b) for (let y = y0; y < y1; y++) T.t.fill(1, y * W + x0, y * W + Math.max(x0, x1));
    const root = node(0, 0, W, H);
    cut(T, root);
    const lv = leaves(root, []);
    // numpy's nanargmax: NaN taken as -Infinity, the first of the largest
    b.forEach((box, i) => {
      let j = -1, best = -Infinity;
      lv.forEach((l, k) => { let o = overlap(box, [l.x0, l.y0, l.x1, l.y1]); if (Number.isNaN(o)) o = -Infinity; if (j < 0 || o > best) { best = o; j = k; } });
      lv[j].lines.push(i);
    });
    sortNode(root, b, !!rtl);
    const out = new Array(boxes.length).fill(-1);
    rank(root, out, 0);
    return out;
  }

  // a score as NDL's page XML keeps it, to three places (Python's format: halves to even; score x 1000 is exact, the
  // score being a float32)
  const conf3 = (s) => ME.RecogImage.pyRound(s * 1000) / 1000;
  function same(a, b) {
    const aa = (a[2] - a[0]) * (a[3] - a[1]), ba = (b[2] - b[0]) * (b[3] - b[1]);
    const iw = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), ih = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    return iw * ih / Math.min(aa, ba) > 0.9;
  }

  function order(boxes) {
    const r = ranks(boxes);
    const seq = boxes.map((_, i) => i).sort((p, q) => r[p] - r[q]).map((i) => boxes[i]);
    const out = [];
    for (const b of seq) {
      if (out.length && same(out[out.length - 1], b)) {
        if (conf3(out[out.length - 1][4]) >= conf3(b[4])) continue;
        out[out.length - 1] = b;
        continue;
      }
      out.push(b);
    }
    return out;
  }

  /* ---------- a box as a line ---------- */

  function line(box, w, h) {
    const x0 = Math.max(0, box[0]), y0 = Math.max(0, box[1]), x1 = Math.min(w, box[2]), y1 = Math.min(h, box[3]);
    if (x1 - x0 < 2 || y1 - y0 < 2) return null;
    if (y1 - y0 > x1 - x0) {
      // a column read downwards: the cut's row r is the box's px column x1 - 1 - r, its column u the px row y0 + u
      const above = Math.floor((x1 - x0) / 2), cx = x1 - 0.5 - above;
      return { baseline: [[cx, y0], [cx, y1 - 1]], outline: [[x1, y0], [x1, y1], [x0, y1], [x0, y0]], band: [above, (x1 - x0) - above], vertical: true };
    }
    const above = Math.floor((y1 - y0) / 2), cy = y0 + above - 0.5;
    return { baseline: [[x0, cy], [x1 - 1, cy]], outline: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], band: [above, (y1 - y0) - above], vertical: false };
  }

  /* ---------- a codex's lines from Manuscribe's segmenter ---------- */

  // numpy's interp: xp ascending; held at the ends; between two points, slope times the way from the left one
  function interp(x, xp, fp) {
    const n = xp.length;
    if (x < xp[0]) return fp[0];
    if (x > xp[n - 1] || x === xp[n - 1]) return fp[n - 1];
    let lo = 0, hi = n - 1;                          // the last j with xp[j] <= x
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xp[m] <= x) lo = m; else hi = m; }
    const slope = (fp[lo + 1] - fp[lo]) / (xp[lo + 1] - xp[lo]);
    let v = slope * (x - xp[lo]) + fp[lo];
    if (Number.isNaN(v)) { v = slope * (x - xp[lo + 1]) + fp[lo + 1]; if (Number.isNaN(v) && fp[lo] === fp[lo + 1]) v = fp[lo]; }
    return v;
  }
  const byX = (pts) => pts.slice().sort((p, q) => (p[0] - q[0]) || (p[1] - q[1]));
  const at = (bl, x) => interp(x, bl.map((q) => q[0]), bl.map((q) => q[1]));

  function pieceBand(piece) {
    const bl = byX(piece.baseline), x0 = bl[0][0], x1 = bl[bl.length - 1][0], poly = piece.boundary;
    if (poly.length < 3) return [8.0, 3.0];
    const ups = poly.map(([x, y]) => at(bl, Math.min(Math.max(x, x0), x1)) - y);
    return [Math.max(2.0, Math.max(...ups)), Math.max(2.0, Math.max(...ups.map((u) => -u)))];
  }

  // numpy's percentile (linear, and its way of interpolating) of 8-bit values, by counting
  function percentile(counts, n, q) {
    const idx = (q / 100) * (n - 1), lo = Math.floor(idx), hi = Math.min(lo + 1, n - 1), t = idx - lo;
    const kth = (k) => { let c = 0; for (let v = 0; v < 256; v++) { c += counts[v]; if (c > k) return v; } return 255; };
    const a = kth(lo), b = kth(hi), d = b - a;
    return t >= 0.5 ? b - d * (1 - t) : a + d * t;
  }

  function gaps(dark, x0, least) {
    const runs = [];
    let start = -1;
    for (let i = 0; i <= dark.length; i++) {
      const d = i === dark.length || dark[i];
      if (!d && start < 0) start = i;
      else if (d && start >= 0) { if (i - start >= least && start > 0 && i < dark.length) runs.push([x0 + start, x0 + i - 1]); start = -1; }
    }
    return runs;
  }

  function splitGutters(pieces, bands, g, W, H) {
    const prof = pieces.map((l, k) => {
      const bl = byX(l.baseline), [a, b] = bands[k];
      const x0 = Math.trunc(Math.max(0, bl[0][0])), x1 = Math.trunc(Math.min(W - 1, bl[bl.length - 1][0]));
      const xp = bl.map((q) => q[0]), fp = bl.map((q) => q[1]), cols = [];
      for (let x = x0; x <= x1; x++) {
        const y = interp(x, xp, fp);
        cols.push([Math.min(H - 1, Math.max(0, Math.trunc(y - a))), Math.min(H - 1, Math.max(0, Math.trunc(y + b)))]);
      }
      return { x0, x1, cols };
    });
    const counts = new Float64Array(256);
    let n = 0;
    for (const p of prof) for (let i = 0; i < p.cols.length; i += 7) { const x = p.x0 + i, [t, bt] = p.cols[i]; for (let y = t; y <= bt; y++) { counts[g[y * W + x]]++; n++; } }
    if (!n) { counts[255] = 1; n = 1; }
    const thr = (percentile(counts, n, 90) + percentile(counts, n, 5)) / 2;
    const darks = prof.map((p) => p.cols.map(([t, bt], i) => { let c = 0; const x = p.x0 + i; for (let y = t; y <= bt; y++) if (g[y * W + x] < thr) c++; return c >= 2; }));
    const span = new Int32Array(W), gapc = new Int32Array(W);
    prof.forEach((p, k) => {
      if (!p.cols.length) return;
      for (let x = p.x0; x <= p.x1; x++) span[x]++;
      for (const [a, b] of gaps(darks[k], p.x0, 0.8 * (bands[k][0] + bands[k][1]))) for (let x = a; x <= b; x++) gapc[x]++;
    });
    const runs = [];
    for (let x = 0; x < W;) {
      if (gapc[x] >= 3 && gapc[x] * 2 >= span[x]) { let x1 = x; while (x1 + 1 < W && gapc[x1 + 1] >= 3 && gapc[x1 + 1] * 2 >= span[x1 + 1]) x1++; runs.push([x, x1]); x = x1 + 1; } else x++;
    }
    const outP = [], outB = [];
    pieces.forEach((l, k) => {
      const bl = byX(l.baseline), band = bands[k], h = band[0] + band[1], p = prof[k], cuts = [];
      for (const [gx0, gx1] of runs) {
        if (!p.cols.length || p.x0 >= gx0 || p.x1 <= gx1) continue;
        const near = gaps(darks[k], p.x0, 0.25 * h).filter((r) => r[1] >= gx0 - h && r[0] <= gx1 + h);
        if (near.length) { let best = near[0]; for (const r of near) if (r[1] - r[0] > best[1] - best[0]) best = r; cuts.push(best); }
      }
      if (!cuts.length) { outP.push(l); outB.push(band); return; }
      cuts.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
      const edges = [bl[0][0] - 1].concat(...cuts, [bl[bl.length - 1][0] + 1]);
      for (let e = 0; e < edges.length; e += 2) {
        const lo = edges[e], hi = edges[e + 1];
        const part = [[Math.max(lo, bl[0][0]), at(bl, lo)]].concat(bl.filter((q) => lo < q[0] && q[0] < hi), [[Math.min(hi, bl[bl.length - 1][0]), at(bl, hi)]]);
        if (part[part.length - 1][0] - part[0][0] >= 2) { outP.push({ baseline: part, boundary: l.boundary.filter((q) => lo <= q[0] && q[0] <= hi) }); outB.push(band); }
      }
    });
    return { pieces: outP, bands: outB };
  }

  function pieceRows(pieces0, g, W, H, rtl) {
    if (!pieces0.length) return [];
    const { pieces, bands } = splitGutters(pieces0, pieces0.map(pieceBand), g, W, H);
    const boxes = pieces.map((l) => {
      const pts = l.boundary.concat(l.baseline), xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      return [Math.trunc(Math.min(...xs)), Math.trunc(Math.min(...ys)), Math.trunc(Math.max(...xs)) + 1, Math.trunc(Math.max(...ys)) + 1, 1.0];
    });
    const r = ranks(boxes, rtl), rows = [];
    for (const i of pieces.map((_, k) => k).sort((p, q) => r[p] - r[q])) {
      const bl = byX(pieces[i].baseline), [a, b] = bands[i];
      if (rows.length) {
        const prev = rows[rows.length - 1], pbl = prev[0], [pa, pb] = prev[1], lh = Math.max(pa + pb, a + b);
        // R carries on L's baseline, L on the left: it starts at most a fifth of a line back from where L ends, at
        // most four lines on, and level with it
        const carries = (L, R) => { const gap = R[0][0] - L[L.length - 1][0]; return -0.2 * lh <= gap && gap <= 4 * lh && Math.abs(R[0][1] - L[L.length - 1][1]) <= 0.4 * Math.max(pa, a); };
        // the next piece carries on the row to its right; on a page written right to left, first to its left (the
        // baseline still joined from left to right)
        const joined = rtl && carries(bl, pbl) ? bl.concat(pbl) : carries(pbl, bl) ? pbl.concat(bl) : null;
        if (joined) {
          rows[rows.length - 1] = [joined, [Math.max(pa, a), Math.max(pb, b)]];
          continue;
        }
      }
      rows.push([bl, [a, b]]);
    }
    return rows.map(([bl, [a, b]]) => ({ baseline: bl, band: [a, b], outline: bl.map(([x, y]) => [x, y - a]).concat(bl.slice().reverse().map(([x, y]) => [x, y + b])) }));
  }

  ME.RecogCols = { detectorImage, detectorInput, found, ranks, order, line, floorDiv, interp, percentile, pieceBand, splitGutters, pieceRows };
});
