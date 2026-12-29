'use strict';
/* Recognition in the browser: a row cut out of the page, straightened along its baseline, scaled for the recogniser,
   and the recogniser's output decoded, as the reference pipeline does it (manuscript_ocr's msocr/linecut.py, and
   reference.py's cut, recogniser_input and decode). Checked against the reference's stage fixtures by
   tests/t-recog-conformance.js. Uses ME.RecogImage (recogimage.js loads first).

   bandOf(baseline, outline)            [above, below] in px: the largest offset of the outline's top over the
                                        baseline and of its bottom under it
   cutLine(page, w, h, ch, baseline, above, below, smooth)
                                        -> {data, width, height, channels}: one column for every px of the baseline's
                                        length, one row for every px of the band; column u is the point at distance u
                                        along the baseline, its direction taken over `smooth` px either side; row v is
                                        that point moved v - above + 0.5 px along the normal; each pixel read from the
                                        page by bilinear interpolation (white outside), rounded half to even
   cut(page, w, h, ch, baseline, outline, P, band)   the row's line image (P: pipeline.json); its band [above,
                                        below] measured from the outline (bandOf), or given (a line found as a box,
                                        RecogCols.line: a column's outline lies beside its baseline, not above it)
   input(crop, P, recipe)               -> {data: Float32Array, width, height, channels}: grey, scaled to the
                                        recogniser's height (PIL's bilinear), ink high (1 - grey / 255 in float32); an
                                        adapted model's recipe (its manifest's `prepare`: msocr/adapt.py) gives its own
                                        height and stride, `pad` px of white (0) on each side, and `binarise` t
                                        (the grey line black under t, white above, first), and `scale` pm1: ink low,
                                        2 (v / 255 - 0.5), white padding 1 (Rabus's CRNN); or, with `channels`
                                        (BGR, RGB), the line in colour resized to `width` x `height` whatever its
                                        proportions (the filter `resize`), each value v / 255, or 2 (v / 255 - 0.5)
                                        where `scale` is pm1, three planes (NDL's PARSeq: msocr reference's
                                        recogniser_input; with no `width`, the height and a width in proportion,
                                        padded on the right to `min_width` with `fill`: PaddleOCR's); with `colour`,
                                        kraken's colour line (PP-OCRv6): R, G and B each scaled to the height, padded
                                        and ink high as the grey line is
   image(crop, recipe)                  a colour recipe's line resized: [R, G, B] planes of width x height
   toTC(y, how)                         a recogniser's output as {data, T, C}: Manuscribe's own give (1, T, C);
                                        kraken's (1, C, 1, T) (`how.layout` NC1T: the manifest's `decode`); a CRNN
                                        whose time comes first (T, 1, C) (TNC: ThaOCR's)
   decode(logits, T, C, chars, how)     greedy CTC: the best class of every column, repeats and blanks (class 0, or
                                        `how.blank`) dropped -> {text, conf}: conf the mean probability of the classes
                                        kept, in %; letters that come decomposed (`how.normal` NFD) are composed (NFC),
                                        a composed letter given the least probability of its parts; an attention
                                        decoder's output (`how.kind` parseq): the best class of each step up to the
                                        first end (class 0), each a letter (class k + 1 is chars[k]); a model reading in
                                        display order (`how.bidi`, kraken's) has its line put in logical order first
                                        (RecogBidi.reorder); an output already of probabilities (`how.probs`,
                                        PaddleOCR's) is read as it is
   The page is the page's pixels as read (grey, RGB or RGBA: `ch` values a pixel), not the grey page: the reference
   cuts the colour page and turns the line image grey afterwards. */
(window.ME.recogModule = window.ME.recogModule || function (f) { (window.ME.recogSources = window.ME.recogSources || []).push(f); f(window.ME); })(function (ME) {
  const pyRound = (x) => ME.RecogImage.pyRound(x);
  const hyp = (x, y) => Math.sqrt(x * x + y * y);

  // numpy's pairwise sum of a float64 array (np.sum)
  function pairwise(a, lo, n) {
    if (n < 8) {
      let r = -0;
      for (let i = 0; i < n; i++) r += a[lo + i];
      return r;
    }
    if (n <= 128) {
      const r = [];
      for (let j = 0; j < 8; j++) r.push(a[lo + j]);
      let i = 8;
      for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += a[lo + i + j];
      let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
      for (; i < n; i++) res += a[lo + i];
      return res;
    }
    let n2 = Math.floor(n / 2);
    n2 -= n2 % 8;
    return pairwise(a, lo, n2) + pairwise(a, lo + n2, n - n2);
  }

  // the polyline's segments and the distance along it at which each starts
  function course(pts) {
    const m = pts.length - 1, sx = new Float64Array(m), sy = new Float64Array(m), lens = new Float64Array(m), cum = new Float64Array(m + 1);
    for (let k = 0; k < m; k++) {
      sx[k] = pts[k + 1][0] - pts[k][0];
      sy[k] = pts[k + 1][1] - pts[k][1];
      lens[k] = hyp(sx[k], sy[k]);
      cum[k + 1] = cum[k] + lens[k];
    }
    return { pts, sx, sy, lens, cum };
  }

  // the point at distance u along the polyline, clamped to its ends
  function along(c, u) {
    const { cum, lens } = c, m = lens.length;
    u = Math.min(Math.max(u, 0), cum[m]);
    let lo = 0, hi = cum.length;                     // the number of starts at or before u (searchsorted, side right)
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] <= u) lo = mid + 1; else hi = mid; }
    const k = Math.min(Math.max(lo - 1, 0), m - 1);
    const t = (u - cum[k]) / Math.max(lens[k], 1e-9);
    return [c.pts[k][0] + c.sx[k] * t, c.pts[k][1] + c.sy[k] * t];
  }

  function cutLine(page, w, h, ch, baseline, above, below, smooth) {
    let pts = baseline.filter((p, i) => i === 0 || hyp(p[0] - baseline[i - 1][0], p[1] - baseline[i - 1][1]) > 1e-6).map((p) => [+p[0], +p[1]]);
    if (pts.length < 2) pts = [pts[0], [pts[0][0] + 1, pts[0][1]]];
    const c = course(pts);
    const cols = pyRound(pairwise(c.lens, 0, c.lens.length)) + 1;
    above = pyRound(above); below = pyRound(below);
    const rows = above + below;
    const out = new Uint8Array(rows * cols * ch);
    const acc = new Float64Array(ch);
    for (let u = 0; u < cols; u++) {
      const p = along(c, u), a = along(c, u + smooth), b = along(c, u - smooth);
      let dx = a[0] - b[0], dy = a[1] - b[1];
      const norm = Math.max(hyp(dx, dy), 1e-9);
      dx /= norm; dy /= norm;
      const nx = -dy, ny = dx;                        // the normal, down the page for a level line
      for (let r = 0; r < rows; r++) {
        const v = r - above + 0.5;
        const x = p[0] + v * nx, y = p[1] + v * ny;
        const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
        acc.fill(0);
        for (let dyi = 0; dyi < 2; dyi++) {
          const wy = dyi ? fy : 1.0 - fy, yi = y0 + dyi;
          for (let dxi = 0; dxi < 2; dxi++) {
            const wx = dxi ? fx : 1.0 - fx, xi = x0 + dxi, wgt = wx * wy;
            const inside = xi >= 0 && xi < w && yi >= 0 && yi < h, at = (yi * w + xi) * ch;
            for (let k = 0; k < ch; k++) acc[k] = acc[k] + (inside ? page[at + k] : 255.0) * wgt;
          }
        }
        const o = (r * cols + u) * ch;
        for (let k = 0; k < ch; k++) out[o + k] = Math.min(255, Math.max(0, pyRound(acc[k])));
      }
    }
    return { data: out, width: cols, height: rows, channels: ch };
  }

  function bandOf(baseline, outline) {
    const n = baseline.length;
    let above = -Infinity, below = -Infinity;
    for (let i = 0; i < n; i++) {
      above = Math.max(above, baseline[i][1] - outline[i][1]);
      below = Math.max(below, outline[outline.length - 1 - i][1] - baseline[i][1]);
    }
    return [above, below];
  }

  function cut(page, w, h, ch, baseline, outline, P, band) {
    const [above, below] = band || bandOf(baseline, outline);
    return cutLine(page, w, h, ch, baseline, above, below, P.cutter.smooth);
  }

  // (no `width`: the line's height and a width in proportion, as PaddleOCR's)
  function imageSize(crop, r) {
    return r.width ? [r.width, r.height] : ME.RecogImage.recogniserSize(crop.width, crop.height, r.height, r.stride || 8);
  }
  function image(crop, r) {
    const R = ME.RecogImage, [w, h] = imageSize(crop, r);
    return R.channels(crop.data, crop.width, crop.height, crop.channels, 3).map((p) => R.resize(p, crop.width, crop.height, w, h, r.resize || 'bilinear'));
  }

  function input(crop, P, recipe) {
    const R = ME.RecogImage, r = recipe || {};
    if (r.colour) {
      // kraken's colour lines (PP-OCRv6): each of R, G and B scaled, padded and made ink high as a grey line is
      const [rw, rh] = R.recogniserSize(crop.width, crop.height, r.height, r.stride || P.recogniser.stride);
      const planes = R.channels(crop.data, crop.width, crop.height, crop.channels, 3).map((q) => R.resize(q, crop.width, crop.height, rw, rh));
      const pad = r.pad || 0, W = rw + 2 * pad, n = W * rh, data = new Float32Array(3 * n);
      for (let c = 0; c < 3; c++) for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) data[c * n + y * W + pad + x] = Math.fround(1 - Math.fround(planes[c][y * rw + x] / 255));
      return { data, width: W, height: rh, channels: 3 };
    }
    if (r.channels === 'BGR' || r.channels === 'RGB') {
      const planes = image(crop, r), [w, h] = imageSize(crop, r), W = Math.max(w, r.min_width || 0), n = W * h;
      const order = r.channels === 'BGR' ? [2, 1, 0] : [0, 1, 2], pm1 = r.scale === 'pm1';
      // (PaddleOCR's line: padded on the right to its least width with `fill`, 0 once scaled: a mid grey)
      const data = new Float32Array(3 * n).fill(r.fill || 0);
      for (let c = 0; c < 3; c++) {
        const p = planes[order[c]];
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[c * n + y * W + x] = Math.fround(pm1 ? 2.0 * (p[y * w + x] / 255.0 - 0.5) : p[y * w + x] / 255.0);
      }
      return { data, width: W, height: h, channels: 3 };
    }
    let g = crop.channels === 1 ? crop.data : R.grey(crop.data, crop.width, crop.height, crop.channels);
    // a model trained on black and white lines (CHAT): grey under the threshold black, the rest white, before resizing
    if (r.binarise) { const t = r.binarise; g = g.map((v) => (v < t ? 0 : 255)); }
    const [rw, rh] = R.recogniserSize(crop.width, crop.height, r.height || P.recogniser.height, r.stride || P.recogniser.stride);
    const small = R.resize(g, crop.width, crop.height, rw, rh, r.resize || 'bilinear');   // (EasyOCR's: bicubic)
    const pad = r.pad || 0, W = rw + 2 * pad;
    const data = new Float32Array(W * rh);          // the padding white: 0 once the ink is high
    if (r.scale === 'pm1') {
      // ink low, as Rabus's CRNN takes a line: 2 (v / 255 - 0.5), from -1 for black to 1 for white (its padding)
      data.fill(1);
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) data[y * W + pad + x] = Math.fround(2.0 * (small[y * rw + x] / 255.0 - 0.5));
      return { data, width: W, height: rh, channels: 1 };
    }
    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) data[y * W + pad + x] = Math.fround(1 - Math.fround(small[y * rw + x] / 255));
    return { data, width: W, height: rh, channels: 1 };
  }

  // y: {data, dims} as ONNX Runtime gives it, or {data, T, C} already
  function toTC(y, how) {
    if (y.T !== undefined) return y;
    const d = y.dims;
    // (a CRNN whose time comes first, (T, 1, C): ThaOCR's; batch 1, so its values lie as (T, C) already)
    if (how && how.layout === 'TNC') return { data: y.data, T: d[0], C: d[2] };
    if (!how || how.layout !== 'NC1T') return { data: y.data, T: d[1], C: d[2] };
    const C = d[1], T = d[3], out = new Float32Array(T * C);
    for (let c = 0; c < C; c++) for (let t = 0; t < T; t++) out[t * C + c] = y.data[c * T + t];
    return { data: out, T, C };
  }

  // decomposed letters composed, each composed cluster (a letter and the marks after it) given the least of its parts'
  // digits; where composing the clusters one by one is not composing the whole (never in Latin), the whole is composed
  // and every letter given the line's least
  function compose(r) {
    const nfc = r.text.normalize('NFC');
    if (nfc === r.text) return r;
    let text = '', letters = '', pcts = '', at = 0;
    for (const cl of r.text.match(/\P{M}\p{M}*|\p{M}+/gu) || []) {
      const n = cl.length, l = r.letters.slice(at, at + n), p = [];
      for (let k = 0; k < n; k++) p.push(r.pcts.slice(2 * (at + k), 2 * (at + k) + 2));
      const c = cl.normalize('NFC');
      text += c;
      letters += (l.length ? [...l].sort()[0] : '0').repeat(c.length);
      pcts += (p.length ? p.sort()[0] : '00').repeat(c.length);
      at += n;
    }
    if (text !== nfc) {
      const lo = [...r.letters].sort()[0] || '0', plo = (r.pcts.match(/../g) || ['00']).sort()[0];
      return Object.assign({}, r, { text: nfc, letters: lo.repeat(nfc.length), pcts: plo.repeat(nfc.length) });
    }
    return Object.assign({}, r, { text, letters, pcts });
  }

  // -> {text, conf: the mean probability of its letters in %, letters: each letter's probability in tenths, a digit
  // for each UTF-16 unit of the letter ('0': under 0.1 ... '9': 0.9 and over), so that letters[k] goes with text[k],
  // pcts: the same in whole per cent, two digits for each unit ('00' ... '99', 99 also for 100 %), pcts[2k, 2k+2] with text[k]}
  function decode(logits, T, C, chars, how) {
    if (how && how.kind === 'parseq') return decodeSteps(logits, T, C, chars);
    const blank = (how && how.blank) || 0;
    let text = '', sum = 0, kept = 0, prev = blank, letters = '', pcts = '';
    for (let t = 0; t < T; t++) {
      const o = t * C;
      let best = 0;
      for (let c = 1; c < C; c++) if (logits[o + c] > logits[o + best]) best = c;
      if (best !== prev && best !== blank) {
        let z = 0;
        // (an output already of probabilities, PaddleOCR's: the best one's own; else softmax)
        if (how && how.probs) z = 1 / logits[o + best];
        else for (let c = 0; c < C; c++) z += Math.exp(logits[o + c] - logits[o + best]);
        const ch = chars[best > blank ? best - 1 : best];
        text += ch;
        sum += 1 / z;
        kept++;
        letters += String(Math.min(9, Math.floor(10 / z))).repeat(ch.length);
        pcts += String(Math.min(99, Math.floor(100 / z))).padStart(2, '0').repeat(ch.length);
      }
      prev = best;
    }
    let r = { text, conf: 100 * (kept ? sum / kept : 0), letters, pcts };
    // a model that reads in display order (kraken's): into logical order first, then composed (recogbidi.js)
    if (how && how.bidi) r = ME.RecogBidi.reorder(r, how.bidi);

    // Script conversion: transliterate text if inputScript and outputScript differ
    if (how && how.inputScript && how.outputScript && how.inputScript !== how.outputScript) {
      const origText = r.text;
      let text;
      // Try aksharamukha first (if loaded in browser)
      if (window && window.ME && window.ME.aksharamukha && window.ME.aksharamukha.transliterate) {
        text = window.ME.aksharamukha.transliterate(r.text, how.inputScript, how.outputScript);
      } else if (window && window.ME && window.ME.Translit && window.ME.Translit.convert) {
        // Fall back to translit.js for common scripts (ITRANS, HK, SLP1 <-> Devanagari, IAST)
        // Map script tags to Translit mode format
        const mode = scriptToTranslitMode(how.inputScript, how.outputScript);
        if (mode) {
          text = window.ME.Translit.convert(mode, r.text);
        } else {
          // Unsupported conversion; keep original text
          text = origText;
        }
      } else {
        // No transliteration available; keep original text
        text = origText;
      }
      // Adjust pcts to match new text length (each char may expand/contract)
      if (text !== origText) {
        pcts = adjustPcts(pcts, text, how.inputScript, how.outputScript);
        // Adjust conf proportionally to text length change
        r.conf = Math.round(r.conf * text.length / (origText.length || 1));
      }
      r.text = text;
    }

    return (how && how.normal === 'NFD') ? compose(r) : r;
  }

  // an attention decoder's steps: a letter a step, up to the first end (class 0)
  function decodeSteps(logits, T, C, chars) {
    let text = '', sum = 0, kept = 0, letters = '', pcts = '';
    for (let t = 0; t < T; t++) {
      const o = t * C;
      let best = 0;
      for (let c = 1; c < C; c++) if (logits[o + c] > logits[o + best]) best = c;
      if (best === 0) break;
      let z = 0;
      for (let c = 0; c < C; c++) z += Math.exp(logits[o + c] - logits[o + best]);
      const ch = chars[best - 1];
      text += ch;
      sum += 1 / z;
      kept++;
      letters += String(Math.min(9, Math.floor(10 / z))).repeat(ch.length);
      pcts += String(Math.min(99, Math.floor(100 / z))).padStart(2, '0').repeat(ch.length);
    }
    return { text, conf: 100 * (kept ? sum / kept : 0), letters, pcts };
  }

  // Adjust pcts string when text length changes due to transliteration
  // pcts has two digits per UTF-16 unit of letters; redistribute proportionally
  // Map script tags to translit.js Translit.convert mode format
  // translit.js supports: itrans-deva, itrans-iast, hk-deva, hk-iast, slp1-deva, slp1-iast
  function scriptToTranslitMode(fromScript, toScript) {
    if (!fromScript || !toScript) return null;
    const from = fromScript.charAt(0).toUpperCase() + fromScript.slice(1).toLowerCase();
    const to = toScript.charAt(0).toUpperCase() + toScript.slice(1).toLowerCase();
    
    // Build mode string for Translit.convert
    // Mode format: fromScheme-toScheme
    // Supported fromSchemes: itrans, hk, slp1
    // Supported toSchemes: deva, iast
    const fromScheme = getTranslitScheme(from);
    const toScheme = getTranslitScheme(to);
    
    if (!fromScheme || !toScheme) return null;
    
    // Determine direction
    // If from is Devanagari and to is ITRANS/HK/SLP1/IAST
    if (from === 'Devanagari') {
      return `${fromScheme}-${toScheme}`;
    }
    // If from is ITRANS/HK/SLP1 and to is Devanagari
    if (fromScheme && toScheme === 'deva') {
      return `${fromScheme}-deva`;
    }
    // If from is ITRANS/HK/SLP1 and to is IAST
    if (fromScheme && toScheme === 'iast') {
      return `${fromScheme}-iast`;
    }
    return null;
  }
  
  // Get the translit.js scheme name from a script tag
  function getTranslitScheme(script) {
    const s = script.charAt(0).toUpperCase() + script.slice(1).toLowerCase();
    const mapping = {
      'Devanagari': 'deva',
      'ITRANS': 'itrans',
      'HK': 'hk',
      'SLP1': 'slp1',
      'IAST': 'iast',
    };
    return mapping[s] || null;
  }
  
function adjustPcts(oldPcts, newText, fromScript, toScript) {
    if (!oldPcts || newText.length <= 0) return oldPcts;
    // Count characters in old text (based on letters length concept)
    // We'll redistribute pcts proportionally based on character count
    const oldLen = oldPcts.length / 2; // two digits per char
    const newLen = newText.length;
    if (oldLen === 0 || newLen === 0) return oldPcts;

    // Calculate proportion for each character
    const proportion = oldLen / newLen;
    const newPcts = [];
    for (let i = 0; i < newLen; i++) {
      // Take from corresponding old position, proportionally
      const oldIdx = Math.min(Math.floor(i * proportion), oldLen - 1);
      const start = oldIdx * 2;
      if (start + 2 <= oldPcts.length) {
        newPcts.push(oldPcts.substring(start, start + 2));
      } else {
        // Fallback: use average pct
        const avg = Math.round(
          parseInt(oldPcts.slice(-2), 10) || 50
        );
        newPcts.push(String(avg).padStart(2, '0'));
      }
    }
    return newPcts.join('');
  }

  ME.RecogRead = { bandOf, cutLine, cut, image, input, toTC, decode, compose, pairwise, adjustPcts };
});
