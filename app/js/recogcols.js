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
   ranks(boxes)                NDL's reading order: the rank of each box
   order(boxes)                the boxes in reading order; of two that follow one another and overlap by over 0.9 of
                                  the smaller, the one of the higher score (to three places) kept
   line(box, w, h)             -> {baseline, outline, band: [above, below], vertical} or null: the box, kept to the
                                  page, as a column read downwards or a row read rightwards, its band chosen so that
                                  the cut copies the box's pixels exactly

   The reading order is NDL's, ported from ndlkotenocr-lite (src/reading_order/xy_cut/block_xy_cut.py and
   order/reorder.py), © National Diet Library, Japan, released under CC BY 4.0 (https://github.com/ndl-lab/
   ndlkotenocr-lite), as it runs in Kotenseki-Lite, whose every box is a main-text line: the boxes are drawn on a grid
   of 100·√n cells across the shorter side of the page; the grid is cut recursively where its rows or columns are
   emptiest (an XY-cut); each box goes to the leaf it overlaps most (by NDL's own measure, kept as it is); a leaf of
   mostly vertical lines is read from right to left, else from top to bottom, and the parts of a block cut side by side
   from right to left where its lines are vertical. */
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

  function sortNode(nd, b) {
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
      for (const c of nd.children) { const [n, nv] = sortNode(c, b); nd.n += n; nd.nv += nv; }
      if (xSplit(nd) && vertical(nd)) nd.children.reverse();
    }
    return [nd.n, nd.nv];
  }

  function rank(nd, ranks, r) {
    for (const i of nd.lines) ranks[i] = r++;
    for (const c of nd.children) r = rank(c, ranks, r);
    return r;
  }

  function ranks(boxes) {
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
    sortNode(root, b);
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

  ME.RecogCols = { detectorImage, detectorInput, found, ranks, order, line, floorDiv };
});
