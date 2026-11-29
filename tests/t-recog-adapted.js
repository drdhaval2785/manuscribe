// An outside recognition model adapted for Manuscribe (msocr/adapt.py), held to the reference: for each line of its
// fixtures (python -m msocr.adapt fixtures: CATMuS test lines for the CATMuS Medieval pack), the line made ready by the
// pack's recipe (RecogRead.input with the manifest's `prepare`: its height, its padding) against the reference's input,
// the network run by ONNX Runtime Web's WebAssembly (the browser's binary, under Node) against ONNX Runtime's output,
// and the reading (RecogRead.toTC and decode with the manifest's `decode`: kraken's (1, C, 1, T) output, its letters
// decomposed and composed again) against the reference's. Fixtures: MANUSCRIBE_ADAPTED_FIXTURES=<a pack's fixtures>, or
// every pack under ../../lexicon_manuscripts/manuscript_ocr/data/fixtures/adapted, read with the pack of the same name in
// the recognition site (MANUSCRIBE_RECOG_SITE, or ../../lexicon_manuscripts/manuscribe-models); skipped where there
// are none (they hold manuscript lines, which are not distributed).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { checks, ROOT } = require('./h');
const { readPng } = require('./png');

const T = checks('an adapted recogniser against the reference');
const SITE = process.env.MANUSCRIBE_RECOG_SITE || path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscribe-models');
const BASE = path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscript_ocr', 'data', 'fixtures', 'adapted');
const dirs = process.env.MANUSCRIBE_ADAPTED_FIXTURES ? [process.env.MANUSCRIBE_ADAPTED_FIXTURES]
  : fs.existsSync(BASE) ? fs.readdirSync(BASE).map((d) => path.join(BASE, d)).filter((d) => fs.existsSync(path.join(d, 'lines.json'))) : [];

const ctx = { window: { ME: {} }, Math, Uint8Array, Int32Array, Float32Array, Float64Array, BigInt64Array, Array, Map, Infinity };
vm.createContext(ctx);
for (const f of ['recogimage.js', 'recogread.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'js', f), 'utf8'), ctx, { filename: f });
const RD = ctx.window.ME.RecogRead;
const readF32 = (file) => { const b = fs.readFileSync(file); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };

(async () => {
  if (!dirs.length) { T.skip('all', 'no adapted fixtures at ' + BASE + ' (manuscript_ocr: python -m msocr.adapt fixtures)'); T.done(); return; }
  const ort = require('onnxruntime-web');
  ort.env.wasm.numThreads = 1;
  for (const dir of dirs) {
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
