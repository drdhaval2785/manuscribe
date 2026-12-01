// Lines that run down, in columns (Japanese, Chinese, Korean from the right; Mongolian from the left). The way a
// manuscript's lines run, from its script or as chosen in the Manuscript tab; a block's lines as columns, right to
// left; the guide on the scan beside a column and following the letter down it; a click on the scan finding the column
// and the place along it; the calibration's line divisions between columns; the typing area kept one line to a row.
// Then recognition with a pack whose segmenter finds lines as boxes (NDL 古典籍OCR-Lite, the site's ja-Jpan pack):
// installed with its models fetched from where its makers publish them (here the same files, served by the test, the
// manifest's addresses pointed at them), and a page of the Taketori monogatari read in the worker: its columns in
// reading order, right to left, each kept with its band and marked a column, the guide following them. The second part
// is skipped where the pack, its models (msocr data/outside/) or the page (msocr's page fixtures) are absent.
const fs = require('fs'), path = require('path'), http = require('http'), zlib = require('zlib');
const { launch, sleep, checks, ROOT } = require('./h');
const { readPng } = require('./png');

const SITE = process.env.MANUSCRIBE_RECOG_SITE || path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscribe-models');
const OCR = path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscript_ocr', 'data');

// a PDF of one page from PDF drawing operators, or showing an RGB image
function pdfOf(objs) {
  const parts = [Buffer.from('%PDF-1.4\n')], at = [];
  let len = parts[0].length;
  objs.forEach((o, i) => { const b = Buffer.concat([Buffer.from((i + 1) + ' 0 obj\n'), Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'), Buffer.from('\nendobj\n')]); at.push(len); parts.push(b); len += b.length; });
  parts.push(Buffer.from('xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<</Size ' + (objs.length + 1) + '/Root 1 0 R>>\nstartxref\n' + len + '\n%%EOF\n'));
  return Buffer.concat(parts).toString('base64');
}
const stream = (dict, body) => Buffer.concat([Buffer.from('<<' + dict + '/Length ' + body.length + '>>\nstream\n'), Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'), Buffer.from('\nendstream')]);
// eight columns of "letters" from x 533 leftwards, 60 pt apart, on a leaf of 600 x 420 pt
const W0 = 600, H0 = 420, COLS = 8;
function columnsPdf() {
  let ops = '0.95 0.91 0.8 rg 10 10 580 400 re f 0.15 0.1 0.05 rg\n';
  for (let k = 0; k < COLS; k++) for (let y = 360; y >= 60; y -= 22) ops += (533 - k * 60 - 13) + ' ' + y + ' 26 14 re f\n';
  return pdfOf(['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 ' + W0 + ' ' + H0 + ']/Contents 4 0 R>>', stream('', ops)]);
}
function imagePdf(img) {
  const n = img.width * img.height, rgb = Buffer.alloc(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgb[3 * i + c] = img.data[i * img.channels + (img.channels === 1 ? 0 : c)];
  const pw = 595, ph = Math.round(595 * img.height / img.width), ops = 'q ' + pw + ' 0 0 ' + ph + ' 0 0 cm /Im0 Do Q\n';
  return pdfOf(['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 ' + pw + ' ' + ph + ']/Resources<</XObject<</Im0 5 0 R>>>>/Contents 4 0 R>>', stream('', ops),
    stream('/Type/XObject/Subtype/Image/Width ' + img.width + '/Height ' + img.height + '/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode', zlib.deflateSync(rgb))]);
}

// the site, the NDL pack's manifest given addresses on this server for its models, which are served from msocr's copy
function siteServer(pack, fetched) {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    const send = (body, type) => { res.writeHead(200, { 'content-type': type || 'application/octet-stream', 'access-control-allow-origin': '*' }); res.end(body); };
    if (rel.startsWith('__outside/')) {
      const f = path.join(OCR, 'outside', rel.slice('__outside/'.length));
      if (f.startsWith(path.join(OCR, 'outside')) && fs.existsSync(f)) { fetched.push(path.basename(f)); send(fs.readFileSync(f)); return; }
    }
    const f = path.join(SITE, rel);
    if (!f.startsWith(SITE) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404, { 'access-control-allow-origin': '*' }); res.end(); return; }
    if (rel === 'packs/' + pack + '/manifest.json') {
      const m = JSON.parse(fs.readFileSync(f, 'utf8')), here = 'http://' + req.headers.host + '/__outside/' + pack + '/';
      for (const k of ['segmenter', 'recogniser']) if (m.models[k].fetch) m.models[k].fetch = here + m.models[k].file;
      send(JSON.stringify(m), 'application/json');
      return;
    }
    send(fs.readFileSync(f), rel.endsWith('.json') ? 'application/json' : undefined);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const lev = (a, b) => { let p = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c.push(Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1]))); p = c; } return p[b.length]; };

(async () => {
  const T = checks('Lines in columns');
  const { browser, page } = await launch('columns');
  let server = null;
  try {
    const unit = await page.evaluate(() => {
      const { Model } = ME, out = [], ok = (n, c, x) => out.push([n, !!c, x]);
      const sd = Model.scriptDirection;
      ok('the way the lines run, from the script: Japanese, Chinese, Korean in columns from the right, Mongolian and ʼPhags-pa from the left, Devanagari and Latin across',
        sd('ja-Jpan') === 'vertical-rl' && sd('lzh-Hant') === 'vertical-rl' && sd('ko-Kore') === 'vertical-rl' && sd('mn-Mong') === 'vertical-lr' && sd('xng-Phag') === 'vertical-lr' && sd('sa-Deva') === 'horizontal-tb' && sd('la-Latn') === 'horizontal-tb' && sd('') === 'horizontal-tb',
        [sd('ja-Jpan'), sd('mn-Mong'), sd('sa-Deva')]);
      const q = Model.newProject({ meta: { script: 'ja-Jpan' }, lines: { main: 8 }, pdf: { name: 'x.pdf', pages: 1 } }), e = Model.entries(q)[0];
      q.layout.regions['0'] = { leaf: [0.05, 0.1, 0.9, 0.8], boxes: { main: [0.1, 0.2, 0.8, 0.6] } };
      const r0 = Model.lineRect(q, e, 'main', 0), r7 = Model.lineRect(q, e, 'main', 7);
      const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
      ok('a block\'s lines in a Japanese manuscript are columns, the first at the right, each a column\'s width, the block\'s height, marked as columns',
        Model.direction(q) === 'vertical-rl' && near(r0, [0.8, 0.2, 0.1, 0.6]) && near(r7, [0.1, 0.2, 0.1, 0.6]) && r0.vertical && r7.vertical, [r0, r7]);
      q.layout.direction = 'vertical-lr';
      const l0 = Model.lineRect(q, e, 'main', 0);
      q.layout.direction = 'horizontal-tb';
      const h0 = Model.lineRect(q, e, 'main', 0);
      ok('chosen in the Manuscript tab, the way overrides the script: from the left, the first column at the left; across, the rows as ever',
        near(l0, [0.1, 0.2, 0.1, 0.6]) && l0.vertical && near(h0, [0.1, 0.2, 0.8, 0.075]) && !h0.vertical, [l0, h0]);
      delete q.layout.direction;
      q.layout.type = 'interlinear';
      const g = Model.lineRect(q, e, 'gloss', 0), m = Model.lineRect(q, e, 'main', 0);
      ok('an interlinear gloss to a column lies to its right', g[0] > m[0] && g[0] + g[2] <= 0.9 + 1e-9 && m[0] >= 0.8 - 1e-9 && g.vertical, [g, m]);
      return out;
    });
    for (const [n, ok, x] of unit) T.check(n, ok, x);

    // ---- a manuscript in columns, with a block drawn round its eight columns
    await page.setViewport({ width: 1280, height: 800 });
    await page.evaluate(async (b64, W0, H0) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const p = ME.Model.newProject({ meta: { title: 'Columns', siglum: 'C', script: 'ja-Jpan', textLang: 'ja-Jpan' }, layoutType: 'linear', lines: { main: 8 }, folios: {}, pdf: { name: 'columns.pdf', bytes: bytes.length } });
      const info = await ME.PdfView.load(blob);
      p.pdf.pages = info.pages; p.pdf.size = { width: info.width, height: info.height };
      // the block round the columns (x 83-563, y 46-374 pt from the top), as Calibrate would set it
      p.layout.regions['0'] = { leaf: [10 / W0, 10 / H0, 580 / W0, 400 / H0], boxes: { main: [83 / W0, 46 / H0, 480 / W0, 328 / H0] } };
      const label = ME.Model.entries(p)[0].label;
      p.pages[label] = { boxes: { main: ['いまはむかしたけとりのおきなといふもの', 'ありけり野山にまじりて竹を取りつつ', '', '', '', '', '', ''] } };
      await ME.Store.putProject(p);
      await ME.Store.putPdf(p.id, blob);
      await ME.App.open(p.id);
    }, columnsPdf(), W0, H0);
    for (let k = 0; k < 60 && !(await page.evaluate(() => !!document.querySelector('.pdf-stage canvas'))); k++) await sleep(200);
    await page.evaluate(() => ME.Editor.focusLine('main', 0, 0));
    await sleep(500);
    const guide = await page.evaluate(() => {
      const g = document.querySelector('.pdf-guide'), r = ME.Model.lineRect(ME.App.project, ME.App.entries[ME.App.idx], 'main', 0);
      return { cls: g.className, hidden: g.hidden, left: parseFloat(g.style.left), width: parseFloat(g.style.width), top: parseFloat(g.style.top), height: parseFloat(g.style.height), r: Array.from(r), rows: document.querySelectorAll('#editor-pane .line').length };
    });
    const [rx, ry, rw, rh] = guide.r;
    T.check('the guide on the scan marks the first column, at the right, padded by a quarter of its width on either side (not above and below)',
      !guide.hidden && /\bvertical\b/.test(guide.cls) && Math.abs(guide.left - (rx - rw * 0.25) * 100) < 0.01 && Math.abs(guide.width - rw * 1.5 * 100) < 0.01 && Math.abs(guide.height - rh * 1.02 * 100) < 0.01 && rx > 0.8, guide);
    T.check('the typing area keeps a line to a row: eight rows for the eight columns', guide.rows === 8, guide.rows);

    // the scan zoomed in: it follows the letter down the column
    await page.evaluate(() => ME.PdfView.setZoom(3));
    await sleep(800);
    const at = async (i, off) => { await page.evaluate((i, off) => ME.Editor.focusLine('main', i, off), i, off); await sleep(900); return page.evaluate(() => { const s = document.querySelector('.pdf-scroller'); return { top: s.scrollTop, left: s.scrollLeft, h: s.scrollHeight, ch: s.clientHeight, w: s.scrollWidth, cw: s.clientWidth }; }); };
    const early = await at(0, 2), late = await at(0, 17), other = await at(1, 2);
    T.check('zoomed in, the scan follows the letter down the column: further down for a later letter (' + Math.round(early.top) + ' px, then ' + Math.round(late.top) + ' px)', late.top > early.top + 100, { early, late });
    T.check('and the column being typed is kept in the middle across: the next column, to its left, moves the scan left', other.left < early.left - 50, { early: early.left, other: other.left });
    await page.evaluate(() => ME.PdfView.setZoom(1));
    await sleep(600);

    // a click on the scan: the column under it, and the place down it
    const pick = await page.evaluate(() => {
      const r = ME.Model.lineRect(ME.App.project, ME.App.entries[ME.App.idx], 'main', 1);
      const got = ME.App.pickLine(r[0] + r[2] / 2, r[1] + r[3] * 0.75);
      const el = ME.Editor.lineEl('main', 1);
      return { got, offset: ME.Editor.caretOffset(el), len: ME.Editor.unitText(el).length };
    });
    T.check('a click on the scan three quarters of the way down the second column puts the cursor in its line, three quarters along (' + pick.offset + ' of ' + pick.len + ')',
      pick.got && pick.got.box === 'main' && pick.got.i === 1 && Math.abs(pick.offset - 0.75 * pick.len) <= 2, pick);

    // the Manuscript tab: the way the lines run, from the script unless chosen
    const tab = await page.evaluate(async () => {
      ME.App.project.ui.sidebarTab = 'ms'; ME.App.refreshSidebar(); ME.App.renderMsTab();
      const sel = document.querySelector('[data-action="lines-run"]'), out = { options: sel ? [...sel.options].map((o) => o.textContent) : null, value: sel && sel.value };
      const cls = () => document.querySelector('.pdf-guide').className;
      await new Promise((r) => setTimeout(r, 200));
      sel.value = 'horizontal-tb'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      out.across = { dir: ME.App.project.layout.direction, guide: cls() };
      sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      out.back = { dir: ME.App.project.layout.direction, guide: cls() };
      return out;
    });
    T.check('the Manuscript tab says how the lines run, as the script is written unless chosen (' + (tab.options || [''])[0] + '); chosen across, the guide marks a row, and back again a column',
      tab.options && tab.options.length === 4 && /right to left/.test(tab.options[0]) && /Japanese/.test(tab.options[0]) && tab.value === '' && tab.across.dir === 'horizontal-tb' && !/vertical/.test(tab.across.guide) && tab.back.dir === undefined && /vertical/.test(tab.back.guide), tab);

    // Calibrate: the line divisions between columns
    await page.evaluate(() => { ME.App.calibrate(); });
    for (let k = 0; k < 30 && !(await page.evaluate(() => !!document.querySelector('.calib-rect i'))); k++) await sleep(100);
    const cal = await page.evaluate(() => ({ v: document.querySelectorAll('.calib-rect i.v').length, rows: document.querySelectorAll('.calib-rect i:not(.v)').length, lefts: [...document.querySelectorAll('.calib-rect i.v')].map((i) => parseFloat(i.style.left)) }));
    await page.keyboard.press('Escape');
    for (let k = 0; k < 20 && (await page.evaluate(() => ME.PdfView.calibrating)); k++) await sleep(100);
    T.check('Calibrate divides the block between its columns (7 divisions for 8 columns, none across)', cal.v === 7 && cal.rows === 0 && Math.abs(cal.lefts[0] - 12.5) < 0.01, cal);

    // ---- recognition with a pack that finds lines as boxes
    const index = fs.existsSync(path.join(SITE, 'index.json')) && JSON.parse(fs.readFileSync(path.join(SITE, 'index.json'), 'utf8'));
    const entry = index && index.packs.find((p) => p.script === 'ja-Jpan' && p.origin === 'adapted');
    const man = entry && JSON.parse(fs.readFileSync(path.join(SITE, entry.manifest), 'utf8'));
    const fixDir = man && path.join(OCR, 'fixtures', 'adapted', man.pack);
    const have = man && ['segmenter', 'recogniser'].every((k) => fs.existsSync(path.join(OCR, 'outside', man.pack, man.models[k].file))) && fs.existsSync(path.join(fixDir, 'pages.json'));
    if (!have) { T.skip('recognition in columns', 'no ja-Jpan pack on the site, or its models (' + path.join(OCR, 'outside') + ') or its page fixtures are absent (manuscript_ocr: python -m msocr.adapt ndl, then pages)'); T.check('no errors in the page', !page.errors.length, page.errors); return; }
    const fetched = [];
    server = await siteServer(man.pack, fetched);
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const inst = await page.evaluate(async (url, id) => {
      const P = ME.RecogPack, out = {};
      P.setSource(url);
      const rec = await P.install(url, id);
      out.fetched = rec.fetched;
      out.kept = (await P.installedAll()).map((r) => P.tagOf(r.manifest)).join();
      const b = await P.load('ja-Jpan');
      out.bundle = { tag: b.tag, seg: b.seg, width: b.recipe && b.recipe.width, decode: b.how && b.how.kind, chars: b.chars.length, spacer: b.spacer, lm: !!b.lm };
      // a pack of a kind this Manuscribe does not know is refused, not misread
      out.unknown = [P.usable(Object.assign({}, rec.manifest, { models: Object.assign({}, rec.manifest.models, { segmenter: Object.assign({}, rec.manifest.models.segmenter, { kind: 'mask-lines' }) }) })),
        P.usable(Object.assign({}, rec.manifest, { models: Object.assign({}, rec.manifest.models, { recogniser: Object.assign({}, rec.manifest.models.recogniser, { decode: { kind: 'trocr' } }) }) })), P.usable(rec.manifest)];
      P.savePrefs({ want: 'ja-Jpan' });
      const host = ME.RecogView.settingsPanel();
      document.body.append(host);
      for (let k = 0; k < 100 && !host.querySelector('[data-recog="installed"] strong'); k++) await new Promise((r) => setTimeout(r, 100));
      out.settings = ['segmenter', 'recogniser'].map((k) => (host.querySelector('[data-recog="parts"] [data-part="' + k + '"]') || {}).textContent || '');
      host.remove();
      return out;
    }, url, entry.id);
    const wantBytes = man.models.segmenter.bytes + man.models.recogniser.bytes;
    T.check('the NDL pack (' + entry.id + ') is installed with its two models fetched from where its makers publish them (' + (wantBytes / 1e6).toFixed(1) + ' MB), its characters and settings from the site',
      inst.kept === 'ja-Jpan' && fetched.sort().join() === [man.models.recogniser.file, man.models.segmenter.file].sort().join() && inst.fetched > wantBytes, { inst, fetched });
    T.check('it loads with its detector (' + (inst.bundle.seg && inst.bundle.seg.kind) + ') and its recogniser\'s recipe and decoder (' + inst.bundle.width + ' px wide, ' + inst.bundle.decode + '), ' + inst.bundle.chars + ' characters, no spacer or language model',
      inst.bundle.tag === 'ja-Jpan' && inst.bundle.seg && inst.bundle.seg.kind === 'rtmdet-lines' && inst.bundle.seg.prepare.size === 1024 && inst.bundle.width === 384 && inst.bundle.decode === 'parseq' && inst.bundle.chars === man.models.recogniser.classes - 1 && !inst.bundle.spacer && !inst.bundle.lm, inst.bundle);
    T.check('a pack whose segmenter or decoder is of a kind this Manuscribe does not know is refused; this one is read', /segmenter of a kind/.test(inst.unknown[0]) && /decoder/.test(inst.unknown[1]) && inst.unknown[2] === '', inst.unknown);
    T.check('Settings credits both models to NDL, under their licence, fetched from where they are published', inst.settings.every((t) => /outside model adapted/.test(t) && /CC BY 4\.0/.test(t) && /fetched from where its makers publish it/.test(t) && /National Diet Library/.test(t)), inst.settings);

    // a page of the Taketori monogatari, in a project of its own
    const fx = JSON.parse(fs.readFileSync(path.join(fixDir, 'pages.json'), 'utf8')).pages.find((p) => /^1287221/.test(p.source)) || JSON.parse(fs.readFileSync(path.join(fixDir, 'pages.json'), 'utf8')).pages[0];
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const p = ME.Model.newProject({ meta: { title: 'Taketori', siglum: 'T', script: 'ja-Jpan', textLang: 'ja-Jpan' }, layoutType: 'linear', lines: { main: 8 }, folios: {}, pdf: { name: 'taketori.pdf', bytes: bytes.length } });
      const info = await ME.PdfView.load(blob);
      p.pdf.pages = info.pages; p.pdf.size = { width: info.width, height: info.height };
      await ME.Store.putProject(p);
      await ME.Store.putPdf(p.id, blob);
      await ME.App.open(p.id);
    }, imagePdf(readPng(path.join(fixDir, 'pages', fx.k + '.png'))));
    for (let k = 0; k < 60 && !(await page.evaluate(() => !!document.querySelector('.pdf-stage canvas'))); k++) await sleep(200);
    await page.evaluate(() => { ME.RecogView.last = null; ME.RecogView.recognise(); });
    for (let k = 0; k < 50 && !(await page.evaluate(() => !!document.querySelector('.modal [data-recog="count"]'))); k++) await sleep(100);
    const offered = await page.evaluate(() => ({ space: !!document.querySelector('.modal [data-recog="space"]') }));
    await page.evaluate(() => document.querySelector('.modal .btn.primary').click());
    for (let k = 0; k < 900 && !(await page.evaluate(() => ME.RecogView.last && !document.querySelector('.modal [data-recog="status"]'))); k++) await sleep(200);
    const run = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = p.pages[e.label] || {};
      const prop = Object.entries((pg.proposed || {}).main || {}).map(([i, x]) => ({ i: +i, text: ME.TEI.plainText(x.text), cut: x.cut }));
      const r0 = ME.Model.lineRect(p, e, 'main', 0);
      ME.Editor.focusLine('main', 0, 0);
      return { last: ME.RecogView.last, n: prop.length, count: ME.Model.lineCount(p, e.label, 'main'), texts: prop.map((x) => x.text),
        columns: prop.filter((x) => x.cut && x.cut.v && Array.isArray(x.cut.a) && x.cut.a.length === 2).length,
        xs: prop.map((x) => x.cut && Math.min(...x.cut.o.map((q) => q[0]))), r0: r0 && Array.from(r0).concat([r0.vertical]), from: pg.regions && pg.regions.from, level: p.pages[e.label].level };
    });
    await sleep(300);
    const g2 = await page.evaluate(() => document.querySelector('.pdf-guide').className);
    const want = fx.lines.map((l) => l.text);
    const cer = run.n ? run.texts.slice(0, want.length).reduce((a, t, i) => a + lev(t, want[i] || ''), 0) / want.join('').length : 1;
    T.check('"Recognise this side" reads the page in the worker with the NDL pack (' + (run.last && run.last.times && run.last.times[0] ? run.last.times[0].total + ' ms; ' + Object.entries(run.last.times[0].backends || {}).map(([k, v]) => k + ' ' + v).join(', ') : '') + '), offering no word spaces: ' + run.n + ' columns, as many lines in the block',
      run.last && !run.last.error && !offered.space && Math.abs(run.n - fx.lines.length) <= 1 && run.count === run.n, { n: run.n, want: fx.lines.length, count: run.count, offered, error: run.last && run.last.error });
    T.check('its columns are in reading order, right to left, each kept with its band and marked a column', run.columns === run.n && run.xs.every((x, i) => i === 0 || x < run.xs[i - 1]), run.xs);
    T.check('read from the PDF as drawn here, the text is the reference\'s within ' + (100 * cer).toFixed(1) + ' % (' + JSON.stringify((run.texts[0] || '').slice(0, 17)) + ' for ' + JSON.stringify(want[0].slice(0, 17)) + ')', cer < 0.1, { cer, got: run.texts.slice(0, 3), want: want.slice(0, 3) });
    T.check('the guide on the scan marks the first column found, at the right of the page, as a column; the block taken from the columns found', run.r0 && run.r0[4] === true && run.r0[0] > 0.5 && run.r0[3] > 3 * run.r0[2] && /vertical/.test(g2) && run.from === 'recognition', { r0: run.r0, g2, from: run.from });
    // View › Segmenter's lines over columns: each column found, numbered above its head, the first at the right
    const seg = await page.evaluate(async () => {
      document.getElementById('btn-segments').click();
      await new Promise((r) => setTimeout(r, 300));
      const polys = [...document.querySelectorAll('.pdf-seg polygon')].map((q) => q.getBoundingClientRect()), nums = [...document.querySelectorAll('.pdf-seg .seg-n')];
      const out = { polys: polys.length, tall: polys.every((r) => r.height > 3 * r.width), rtl: polys.every((r, i) => i === 0 || r.left < polys[i - 1].left), vertical: nums.length === polys.length && nums.every((n) => n.classList.contains('vertical')),
        above: nums.length && nums[0].getBoundingClientRect().bottom <= polys[0].top + 2 };
      document.getElementById('btn-segments').click();
      return out;
    });
    T.check('View › Segmenter\'s lines shows the columns found, tall and right to left, each numbered above its head', seg.polys === run.n && seg.tall && seg.rtl && seg.vertical && seg.above, seg);
    T.check('no errors in the page', !page.errors.length, page.errors);
  } finally {
    await browser.close();
    if (server) server.close();
    T.done();
  }
})();
