// An outside recognition model adapted for Manuscribe (msocr/adapt.py), held to the reference: for each line of its
// fixtures (python -m msocr.adapt fixtures: CATMuS test lines for the CATMuS Medieval pack), the line made ready by the
// pack's recipe (RecogRead.input with the manifest's `prepare`: its height, its padding) against the reference's input,
// the network run by ONNX Runtime Web's WebAssembly (the browser's binary, under Node) against ONNX Runtime's output,
// and the reading (RecogRead.toTC and decode with the manifest's `decode`: kraken's (1, C, 1, T) output, its letters
// decomposed and composed again) against the reference's. Fixtures: MANUSCRIBE_ADAPTED_FIXTURES=<a pack's fixtures>, or
// every pack under ../../lexicon_manuscripts/manuscript_ocr/data/fixtures/adapted, read with the pack of the same name in
// the recognition site (MANUSCRIBE_RECOG_SITE, or ../../lexicon_manuscripts/manuscribe-models); skipped where there
// are none (they hold manuscript lines, which are not distributed).
// A pack whose segmenter finds lines as boxes (NDL 古典籍OCR-Lite: python -m msocr.adapt pages, whole pages) is held
// to the reference a stage at a time (RecogCols: the page squared and resized, the boxes found, NDL's reading order,
// each box as a line; RecogRead: the cut, the colour line resized, PARSeq's steps and its reading), then a whole side
// through RecogPage.run. Its models, fetched from their makers, are read from msocr's data/outside/<pack>/.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { checks, ROOT } = require('./h');
const { readPng } = require('./png');

const T = checks('an adapted recogniser against the reference');
const SITE = process.env.MANUSCRIBE_RECOG_SITE || path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscribe-models');
const BASE = path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscript_ocr', 'data', 'fixtures', 'adapted');
const dirs = process.env.MANUSCRIBE_ADAPTED_FIXTURES ? [process.env.MANUSCRIBE_ADAPTED_FIXTURES]
  : fs.existsSync(BASE) ? fs.readdirSync(BASE).map((d) => path.join(BASE, d)).filter((d) => fs.existsSync(path.join(d, 'lines.json')) || fs.existsSync(path.join(d, 'pages.json'))) : [];

const OUTSIDE = path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscript_ocr', 'data', 'outside');
const ctx = { window: { ME: {} }, Math, Uint8Array, Int32Array, Float32Array, Float64Array, BigInt64Array, Array, Map, Infinity, Number, Object, Date, String };
vm.createContext(ctx);
for (const f of ['recogimage.js', 'recogcols.js', 'recogread.js', 'recogpage.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'js', f), 'utf8'), ctx, { filename: f });
const RD = ctx.window.ME.RecogRead, RC = ctx.window.ME.RecogCols, RP = ctx.window.ME.RecogPage;
const readF32 = (file) => { const b = fs.readFileSync(file); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };

(async () => {
  if (!dirs.length) { T.skip('all', 'no adapted fixtures at ' + BASE + ' (manuscript_ocr: python -m msocr.adapt fixtures)'); T.done(); return; }
  const ort = require('onnxruntime-web');
  ort.env.wasm.numThreads = 1;
  for (const dir of dirs) {
    if (fs.existsSync(path.join(dir, 'pages.json'))) { await pages(dir, ort); continue; }
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'lines.json'), 'utf8'));
    const packDir = path.join(SITE, 'packs', meta.pack);
    if (!fs.existsSync(path.join(packDir, 'manifest.json'))) { T.skip(meta.pack, 'its pack is not in ' + SITE); continue; }
    const man = JSON.parse(fs.readFileSync(path.join(packDir, 'manifest.json'), 'utf8'));
    const rec = man.models.recogniser, P = JSON.parse(fs.readFileSync(path.join(packDir, 'pipeline.json'), 'utf8'));
    const chars = JSON.parse(fs.readFileSync(path.join(packDir, rec.chars), 'utf8'));
    const s = await ort.InferenceSession.create(fs.readFileSync(path.join(packDir, rec.file)), { executionProviders: ['wasm'] });
    let worstX = 0, worstY = 0, sameText = 0, worstConf = 0, sameShape = 0;
    const off = [];
    let cer = 0, n = 0;
    const lev = (a, b) => { let p = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c.push(Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1]))); p = c; } return p[b.length]; };
    for (const l of meta.lines) {
      const img = readPng(path.join(dir, 'lines', l.k + '.png'));
      const xi = RD.input(img, P, rec.prepare);
      const want = readF32(path.join(dir, l.k + '.x.f32'));
      if (xi.height === l.shape[2] && xi.width === l.shape[3]) { sameShape++; worstX = Math.max(worstX, maxDiff(xi.data, want)); }
      const y = (await s.run({ x: new ort.Tensor('float32', xi.data, [1, 1, xi.height, xi.width]) })).y;
      const ref = readF32(path.join(dir, l.k + '.y.f32'));
      if (y.data.length === ref.length) worstY = Math.max(worstY, maxDiff(y.data, ref));
      const tc = RD.toTC({ data: y.data, dims: y.dims }, rec.decode);
      const r = RD.decode(tc.data, tc.T, tc.C, chars, rec.decode);
      if (r.text === l.text) sameText++; else off.push(l.k + ': ' + JSON.stringify(r.text.slice(0, 40)) + ' / ' + JSON.stringify(l.text.slice(0, 40)));
      worstConf = Math.max(worstConf, Math.abs(r.conf - l.conf));
      if (r.letters.length !== r.text.length || r.pcts.length !== 2 * r.text.length) off.push(l.k + ': letters ' + r.letters.length + ' for ' + r.text.length);
      cer += lev(r.text, l.truth); n += l.truth.length;
    }
    const N = meta.lines.length;
    T.check(meta.pack + ': each line made ready by the recipe (height ' + rec.prepare.height + ', ' + rec.prepare.pad + ' px of white each side) as the reference makes it (' + sameShape + ' of ' + N + ' the same size; largest difference ' + worstX.toExponential(1) + ')', sameShape === N && worstX <= 1e-6, { sameShape, worstX });
    T.check(meta.pack + ': the network gives what ONNX Runtime gave the reference (largest difference ' + worstY.toExponential(1) + ')', worstY <= 2e-3, worstY);
    T.check(meta.pack + ': its output (' + rec.decode.layout + ') read as the reference reads it, letter for letter (' + sameText + ' of ' + N + ' lines; confidence within ' + worstConf.toFixed(3) + ' points), its decomposed letters composed, each letter keeping its probability', sameText === N && worstConf < 0.01 && !off.length, off);
    T.check(meta.pack + ': it reads these lines about as its makers measured (CER ' + (100 * cer / n).toFixed(2) + ' % against the transcriptions)', cer / n < 0.08, (100 * cer / n).toFixed(2));
  }
  T.done();
})().catch((e) => { console.error(e); process.exit(1); });

// an RGB PNG as one interleaved array, and planes as one interleaved array
const rgbOf = (img) => { const n = img.width * img.height, out = new Uint8Array(3 * n); for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[3 * i + c] = img.data[i * img.channels + (img.channels === 1 ? 0 : c)]; return out; };
const interleave = (planes) => { const n = planes[0].length, out = new Uint8Array(3 * n); for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[3 * i + c] = planes[c][i]; return out; };
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

async function pages(dir, ort) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8'));
  const packDir = path.join(SITE, 'packs', meta.pack);
  if (!fs.existsSync(path.join(packDir, 'manifest.json'))) { T.skip(meta.pack, 'its pack is not in ' + SITE); return; }
  const man = JSON.parse(fs.readFileSync(path.join(packDir, 'manifest.json'), 'utf8'));
  const seg = man.models.segmenter, rec = man.models.recogniser, prep = seg.prepare;
  const fileOf = (m) => [path.join(packDir, m.file), path.join(OUTSIDE, meta.pack, m.file)].find((f) => fs.existsSync(f));
  if (!fileOf(seg) || !fileOf(rec)) { T.skip(meta.pack, 'its models, fetched from their makers, are not in ' + path.join(OUTSIDE, meta.pack) + ' (python -m msocr.adapt ndl)'); return; }
  const P = JSON.parse(fs.readFileSync(path.join(packDir, 'pipeline.json'), 'utf8'));
  const chars = JSON.parse(fs.readFileSync(path.join(packDir, rec.chars), 'utf8'));
  const ss = await ort.InferenceSession.create(fs.readFileSync(fileOf(seg)), { executionProviders: ['wasm'] });
  const rs = await ort.InferenceSession.create(fs.readFileSync(fileOf(rec)), { executionProviders: ['wasm'] });
  const run = async (s, x, dims) => (await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, dims) }))[s.outputNames[0]];
  const st = { squares: 0, dets: 0, boxes: 0, boxOff: [], found: 0, order: 0, lines: 0, crops: 0, nCrops: 0, images: 0, steps: 0, worstLogit: 0, text: 0, worstConf: 0, n: 0, off: [] };
  const pagesRead = [];
  for (const p of meta.pages) {
    const page = readPng(path.join(dir, 'pages', p.k + '.png'));
    page.data = rgbOf(page); page.channels = 3;
    pagesRead.push(page);
    // the page squared and resized, to the last grey level
    const { planes, m } = RC.detectorImage(page, prep);
    if (m === p.m && same(interleave(planes), rgbOf(readPng(path.join(dir, 'pages', p.k + '.det.png'))))) st.squares++;
    // the detector, run here, against the reference's output; the boxes it gives within a px of the reference's
    const { x } = RC.detectorInput(page, prep);
    const dets = (await run(ss, x, [1, 3, prep.size, prep.size])).data, ref = readF32(path.join(dir, 'pages', p.k + '.dets.f32'));
    if (dets.length === ref.length) { st.dets = Math.max(st.dets, maxDiff(dets, ref)); }
    const mine = RC.found(dets, m, prep);
    const near = mine.length === p.found.length && mine.every((b, i) => b.slice(0, 4).every((v, j) => Math.abs(v - p.found[i][j]) <= 1));
    if (near) st.boxes++; else st.boxOff.push(p.source + ': ' + mine.length + ' boxes against ' + p.found.length);
    // from the reference's output on, every stage exactly as the reference's
    const found = RC.found(ref, m, prep);
    if (JSON.stringify(found) === JSON.stringify(p.found)) st.found++;
    const ordered = RC.order(found);
    if (JSON.stringify(ordered) === JSON.stringify(p.order)) st.order++;
    const lines = ordered.map((b) => RC.line(b, p.size[0], p.size[1])).filter(Boolean);
    if (lines.length === p.lines.length && lines.every((l, i) => JSON.stringify([l.baseline, l.outline, l.band, l.vertical]) === JSON.stringify([p.lines[i].baseline, p.lines[i].outline, p.lines[i].band, p.lines[i].vertical]))) st.lines++;
    for (let i = 0; i < Math.min(lines.length, p.lines.length); i++) {
      const l = lines[i], want = p.lines[i];
      const crop = RD.cut(page.data, page.width, page.height, 3, l.baseline, l.outline, P, l.band);
      const cf = path.join(dir, 'crops', p.k + '-' + i + '.png');
      if (fs.existsSync(cf)) { st.nCrops++; const c = readPng(cf); if (c.width === crop.width && c.height === crop.height && same(rgbOf(c), crop.data)) st.crops++; }
      if (same(interleave(RD.image(crop, rec.prepare)), rgbOf(readPng(path.join(dir, 'lines', p.k + '-' + i + '.png'))))) st.images++;
      const xi = RD.input(crop, P, rec.prepare);
      const y = await run(rs, xi.data, [1, xi.channels, xi.height, xi.width]);
      const tc = RD.toTC({ data: y.data, dims: y.dims }, rec.decode);
      let stepsSame = true;
      for (let t = 0; t < tc.T; t++) {
        let best = 0;
        for (let c = 1; c < tc.C; c++) if (tc.data[t * tc.C + c] > tc.data[t * tc.C + best]) best = c;
        if (best !== want.steps[t][0]) stepsSame = false;
        st.worstLogit = Math.max(st.worstLogit, Math.abs(tc.data[t * tc.C + best] - want.steps[t][1]));
      }
      if (stepsSame) st.steps++;
      const r = RD.decode(tc.data, tc.T, tc.C, chars, rec.decode);
      if (r.text === want.text) st.text++; else st.off.push(p.source + ' ' + i + ': ' + JSON.stringify(r.text.slice(0, 20)) + ' / ' + JSON.stringify(want.text.slice(0, 20)));
      if (r.letters.length !== r.text.length || r.pcts.length !== 2 * r.text.length) st.off.push(p.source + ' ' + i + ': letters ' + r.letters.length + ' for ' + r.text.length);
      st.worstConf = Math.max(st.worstConf, Math.abs(r.conf - want.conf));
      st.n++;
    }
  }
  const N = meta.pages.length, L = meta.pages.reduce((a, p) => a + p.lines.length, 0);
  T.check(meta.pack + ': each page padded to a square and resized for the detector (' + prep.size + ', ' + prep.resize + ') as the reference resizes it, to the last grey level (' + st.squares + ' of ' + N + ')', st.squares === N, st.squares);
  T.check(meta.pack + ': the detector gives what ONNX Runtime gave the reference (largest difference ' + st.dets.toExponential(1) + '), and the boxes it finds within a px of the reference\'s (' + st.boxes + ' of ' + N + ' pages)', st.dets <= 2e-2 && st.boxes === N, st.boxOff);
  T.check(meta.pack + ': from the reference\'s output, the boxes found (' + st.found + ' of ' + N + '), NDL\'s reading order and its duplicates dropped (' + st.order + ' of ' + N + '), each box as a line (' + st.lines + ' of ' + N + ') as the reference has them', st.found === N && st.order === N && st.lines === N, st);
  T.check(meta.pack + ': each line cut as the reference cuts it, a column turned a quarter anticlockwise (' + st.crops + ' of ' + st.nCrops + ' kept), and resized in colour for the recogniser (' + st.images + ' of ' + L + '), to the last grey level', st.crops === st.nCrops && st.nCrops > 0 && st.images === L, st);
  T.check(meta.pack + ': the recogniser chooses as for the reference at every step (' + st.steps + ' of ' + L + ' lines; logits within ' + st.worstLogit.toExponential(1) + '), and its steps are read as the reference reads them (' + st.text + ' of ' + L + ' lines, confidence within ' + st.worstConf.toFixed(3) + ' points)', st.steps === L && st.worstLogit <= 1e-2 && st.text === L && st.worstConf < 0.05 && !st.off.length, st.off);
  // a whole side through RecogPage.run, as the worker runs it: one block, the lines in reading order, columns marked
  const p0 = meta.pages[0];
  const nets = { boxes: async (x, S) => (await run(ss, x, [1, 3, S, S])).data, recognise: async (x, h, w, c) => { const y = await run(rs, x, [1, c || 1, h, w]); return { data: y.data, dims: y.dims }; } };
  const res = await RP.run(pagesRead[0], 'linear', nets, { P, chars, recipe: rec.prepare, how: rec.decode, seg: { kind: seg.kind, prepare: prep }, lm: null }, {});
  const main = (res.boxes && res.boxes.main) || [];
  T.check(meta.pack + ': a whole side read by RecogPage.run (' + p0.source + '): one block of ' + main.length + ' lines, read as the reference reads them, its columns marked and their bands kept',
    Object.keys(res.boxes).join() === 'main' && main.length === p0.lines.length && main.every((r, i) => r.text === p0.lines[i].text && r.vertical === p0.lines[i].vertical && JSON.stringify(r.band) === JSON.stringify(p0.lines[i].band)), main.map((r) => r.text.slice(0, 12)));
}
