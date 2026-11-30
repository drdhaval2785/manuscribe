'use strict';
/* Recognition in the browser, first stages: the image operations the reference pipeline (manuscript_ocr's
   msocr/reference.py) does with PIL, done here the same way to the last grey level, so that the networks see in
   Manuscribe what they saw in Python. Checked against the reference's stage fixtures by tests/t-recog-conformance.js.

   grey(rgb, w, h)                      PIL's convert("L"): (R·19595 + G·38470 + B·7471 + 32768) >> 16
   resize(src, sw, sh, dw, dh, filter)  PIL's Image.resize(..., BILINEAR) of an 8-bit grey image: a triangle filter whose
                                        support widens with the scale when shrinking, weights turned into 22-bit fixed
                                        point, a horizontal pass into an 8-bit image, then a vertical pass; filter
                                        'bicubic': PIL's BICUBIC (its cubic convolution, a = -0.5, support 2), the same
                                        passes (a colour image is resized a channel at a time: PIL resizes each band of
                                        an RGB image with the same weights)
   channels(data, w, h, ch, n)          the first n channels of an image of ch channels, each as its own plane
   segmenterSize(w, h, imgH)            the width and height the page is resized to for the segmenter
   recogniserSize(w, h, height, stride) the width and height a line image is resized to for the recogniser
   pyRound(x)                           Python's round(): halves to the even number */
/* Each recognition module (recogimage, recogvector, recogrows, recogread, recogspace, recogpage) is handed to
   recogModule, which keeps its source as well as running it, so that the recognition worker (recogworker.js) can be
   built from the sources: a Worker of a page opened from disk can load nothing. Each file defines recogModule if no
   file before it has, so that any of them can be loaded on its own (the tests do). */
(window.ME.recogModule = window.ME.recogModule || function (f) { (window.ME.recogSources = window.ME.recogSources || []).push(f); f(window.ME); })(function (ME) {
  const PRECISION_BITS = 32 - 8 - 2;
  const ONE = 2 ** PRECISION_BITS;

  function grey(rgb, w, h, channels = 3) {
    const out = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < w * h; i++, j += channels) {
      out[i] = (rgb[j] * 19595 + rgb[j + 1] * 38470 + rgb[j + 2] * 7471 + 0x8000) >>> 16;
    }
    return out;
  }

  // Pillow's filters (Resample.c): bilinear, and bicubic with a = -0.5, and their supports
  const FILTERS = {
    bilinear: { support: 1.0, f: (x) => { if (x < 0.0) x = -x; return x < 1.0 ? 1.0 - x : 0.0; } },
    bicubic: {
      support: 2.0,
      f: (x) => {
        const a = -0.5;
        if (x < 0.0) x = -x;
        if (x < 1.0) return ((a + 2.0) * x - (a + 3.0)) * x * x + 1;
        if (x < 2.0) return (((x - 5) * x + 8) * x - 4) * a;
        return 0.0;
      },
    },
  };

  // Pillow's precompute_coeffs (Resample.c), then normalize_coeffs_8bpc
  function coeffs(inSize, outSize, filter) {
    const F = FILTERS[filter || 'bilinear'];
    const scale = inSize / outSize;
    const filterscale = Math.max(scale, 1.0);
    const support = F.support * filterscale;
    const ksize = Math.ceil(support) * 2 + 1;
    const bounds = new Int32Array(outSize * 2);
    const kk = new Float64Array(outSize * ksize);
    for (let xx = 0; xx < outSize; xx++) {
      const center = (xx + 0.5) * scale;
      const ss = 1.0 / filterscale;
      let xmin = Math.trunc(center - support + 0.5);
      if (xmin < 0) xmin = 0;
      let xmax = Math.trunc(center + support + 0.5);
      if (xmax > inSize) xmax = inSize;
      xmax -= xmin;
      let ww = 0.0;
      for (let x = 0; x < xmax; x++) {
        const w = F.f((x + xmin - center + 0.5) * ss);
        kk[xx * ksize + x] = w;
        ww += w;
      }
      for (let x = 0; x < xmax; x++) if (ww !== 0.0) kk[xx * ksize + x] /= ww;
      bounds[xx * 2] = xmin;
      bounds[xx * 2 + 1] = xmax;
    }
    const k = new Int32Array(outSize * ksize);
    for (let i = 0; i < k.length; i++) {
      k[i] = kk[i] < 0 ? Math.trunc(-0.5 + kk[i] * ONE) : Math.trunc(0.5 + kk[i] * ONE);
    }
    return { ksize, bounds, k };
  }

  const clip8 = (ss) => { const v = Math.floor(ss / ONE); return v < 0 ? 0 : v > 255 ? 255 : v; };

  /* Pillow's ImagingResampleInner: a horizontal pass, then a vertical one; but where the height shrinks by more than
     twice what the width does, the vertical pass first (Pillow 13, "to make the horizontal pass faster": the order
     changes the rounding of the 8-bit image between the passes). Horizontal first, the horizontal pass makes only the
     rows the vertical pass reads. */
  function resize(src, sw, sh, dw, dh, filter) {
    const needH = dw !== sw, needV = dh !== sh;
    const H = coeffs(sw, dw, filter), V = coeffs(sh, dh, filter);
    const horizontalFirst = !((sh - dh) > 0 && (sh - dh) > (sw - dw) * 2);
    // the horizontal pass over `rows` rows of img (iw wide), from row `first` -> dw x rows
    const hPass = (img, iw, rows, first) => {
      const out = new Uint8Array(dw * rows);
      for (let y = 0; y < rows; y++) {
        const row = (y + first) * iw;
        for (let xx = 0; xx < dw; xx++) {
          const xmin = H.bounds[xx * 2], xmax = H.bounds[xx * 2 + 1], o = xx * H.ksize;
          let ss = ONE / 2;
          for (let x = 0; x < xmax; x++) ss += img[row + x + xmin] * H.k[o + x];
          out[y * dw + xx] = clip8(ss);
        }
      }
      return out;
    };
    // the vertical pass over img (iw wide), each output row from rows bounds[2 yy] on -> iw x dh
    const vPass = (img, iw, bounds) => {
      const out = new Uint8Array(iw * dh);
      for (let yy = 0; yy < dh; yy++) {
        const ymin = bounds[yy * 2], ymax = V.bounds[yy * 2 + 1], o = yy * V.ksize;
        for (let xx = 0; xx < iw; xx++) {
          let ss = ONE / 2;
          for (let y = 0; y < ymax; y++) ss += img[(y + ymin) * iw + xx] * V.k[o + y];
          out[yy * iw + xx] = clip8(ss);
        }
      }
      return out;
    };
    if (!needH && !needV) return Uint8Array.from(src);
    if (!horizontalFirst) {
      const v = needV ? vPass(src, sw, V.bounds) : src;
      return needH ? hPass(v, sw, dh, 0) : v;
    }
    if (!needH) return vPass(src, sw, V.bounds);
    // rows counted from the first one the vertical pass uses
    const first = V.bounds[0], last = V.bounds[dh * 2 - 2] + V.bounds[dh * 2 - 1];
    const vb = Int32Array.from(V.bounds);
    for (let i = 0; i < dh; i++) vb[i * 2] -= first;
    const tmp = hPass(src, sw, last - first, first);
    return needV ? vPass(tmp, dw, vb) : tmp;
  }

  function pyRound(x) {
    const f = Math.floor(x), d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  }

  const segmenterSize = (w, h, imgH) => [Math.max(16, pyRound(w * (imgH / h))), imgH];
  const recogniserSize = (w, h, height, stride) => [Math.max(stride * 2, pyRound(w * height / h)), height];

  function channels(data, w, h, ch, n) {
    const out = [];
    for (let c = 0; c < n; c++) {
      const p = new Uint8Array(w * h);
      for (let i = 0, j = c; i < w * h; i++, j += ch) p[i] = data[ch === 1 ? i : j];
      out.push(p);
    }
    return out;
  }

  ME.RecogImage = { grey, resize, channels, pyRound, segmenterSize, recogniserSize };
});
