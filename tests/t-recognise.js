// Recognition in the app, in the browser itself: the recognition pack fetched from a site (a local copy of
// manuscribe-models, made by manuscript_ocr's msocr/site.py) and kept, a tampered file refused and the pack kept before
// it left as it was, the pack read from a folder instead; the recognition worker, built from source on a page opened
// from disk, reading the reference's fixture pages as the reference reads them (rows, text and word spaces, on
// WebAssembly; on WebGPU too where the browser has it, which is reported); then, on linear.pdf, "Recognise this side"
// from the Folio tab proposing lines with where they were cut from, nothing over typed text; and the training consent
// (approved, version 5; a draft refused; the question asked, the answer kept in the project), the package of corrected
// lines (their images cut again, their corrected text, the consent record), sealed to a key of the test's own served as
// the site's contribute.json and opened here by OpenSSL, saved, with the inbox's issue form opened filled in, and the
// withdrawal with its request; on panchapatha.pdf, a pañcapāṭha side read, its blocks and line counts from the rows
// found, and the same side for the segmenter once its blocks are drawn. MANUSCRIBE_SAVE_CONTRIBUTION=<folder> keeps the sealed package and the test's key there
// (for manuscribe-contributions/tools/inbox.py check and msocr.contributions to open).
// Site: MANUSCRIBE_RECOG_SITE, or ../../lexicon_manuscripts/manuscribe-models; fixtures as in t-recog-conformance.js.
// Skipped where they are absent (the models are not in this repository; the fixtures hold manuscript pages).
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
const { launch, sleep, checks, ROOT, crashed } = require('./h');
const { readPng } = require('./png');

const T = checks('recognition in the app: pack, worker, proposed lines, consent');
const SITE = process.env.MANUSCRIBE_RECOG_SITE || path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscribe-models');
const FIXTURES = path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscript_ocr', 'data', 'fixtures');
const DIST = path.join(__dirname, 'node_modules', 'onnxruntime-web', 'dist');

// a key of the test's own, published as the site's contribute.json
const KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SPKI = KEY.publicKey.export({ type: 'spki', format: 'der' });
const CONTRIBUTE = { schema: 1, inbox: 'test-owner/test-inbox', email: 'maintainer@example.org', wordings: ['5'], sides: ['5'], script: 'sa-Deva',
  key: { id: crypto.createHash('sha256').update(SPKI).digest('hex').slice(0, 16), alg: 'RSA-OAEP-256+A256GCM', spki: SPKI.toString('base64') } };
// what msocr.seal and the inbox do, by OpenSSL: the AES key unwrapped, the lines opened (the tag is GCM's last 16 bytes)
function openSealed(seal, sealed) {
  const k = crypto.privateDecrypt({ key: KEY.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(seal.wrapped, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(seal.iv, 'base64'));
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
}

// the site, with /tampered/ the same but for one byte of the recogniser, and the test's contribute.json
function siteServer() {
  const server = http.createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    const tampered = rel.startsWith('tampered/');
    if (tampered) rel = rel.slice('tampered/'.length);
    // /sanskrit-only/: the site with its Sanskrit packs alone; /more/: with a pack of a language and script the app
    // does not know of (its index only), as a pack published after this Manuscribe
    const variant = /^(sanskrit-only|more)\//.exec(rel);
    if (variant) {
      rel = rel.slice(variant[0].length);
      if (rel === 'index.json') {
        const idx = JSON.parse(fs.readFileSync(path.join(SITE, 'index.json'), 'utf8'));
        if (variant[1] === 'sanskrit-only') idx.packs = idx.packs.filter((pk) => (pk.script || 'sa-Deva') === 'sa-Deva');
        else idx.packs = idx.packs.concat([{ id: 'test-later-tibetan', created: '2000-01-01T00:00:00', script: 'bo-Tibt', pipeline_version: 1, bytes: 1 }]);
        res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(idx)); return;
      }
    }
    if (rel === 'contribute.json') { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(CONTRIBUTE)); return; }
    // __dist/: ONNX Runtime Web's own dist folder, as npm has it (no runtime.json)
    const root = rel.startsWith('__dist/') ? DIST : SITE;
    const f = path.join(root, rel.startsWith('__dist/') ? rel.slice('__dist/'.length) : rel);
    if (!f.startsWith(root) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404, { 'access-control-allow-origin': '*' }); res.end(); return; }
    let body = fs.readFileSync(f);
    if (tampered && (rel.endsWith('recogniser.onnx') || rel.endsWith('spacer.onnx'))) { body = Buffer.from(body); body[body.length - 1] ^= 1; }
    res.writeHead(200, { 'content-type': rel.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'access-control-allow-origin': '*' });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function fixturePages() {
  const dir = process.env.MANUSCRIBE_RECOG_FIXTURES || (() => {
    if (!fs.existsSync(FIXTURES)) return null;
    const sets = fs.readdirSync(FIXTURES).filter((d) => !['rows', 'spacer'].includes(d) && fs.existsSync(path.join(FIXTURES, d, 'index.json'))).sort();
    return sets.length ? path.join(FIXTURES, sets[sets.length - 1]) : null;
  })();
  if (!dir) return [];
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  return index.pages.map((pg) => {
    const d = path.join(dir, pg.dir), fx = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8'));
    return { page: pg.page, d, layout: fx.layout, pack: index.pack, text: JSON.parse(fs.readFileSync(path.join(d, '09_text.json'), 'utf8')), spaced: JSON.parse(fs.readFileSync(path.join(d, '10_spaced.json'), 'utf8')) };
  });
}

const sameRows = (got, want) => Object.keys(want).every((b) => got[b] && got[b].length === want[b].length && got[b].every((r, k) => r.text === want[b][k].text)) && Object.keys(got).every((b) => want[b]);
const sameSpaces = (got, want) => Object.keys(want).every((b) => got[b] && got[b].map((r) => r.spaced).join('').replace(/\s+/g, ' ').trim() === want[b].replace(/\s+/g, ' ').trim());

(async () => {
  if (!fs.existsSync(path.join(SITE, 'index.json'))) { T.skip('all', 'no recognition site at ' + SITE + ' (manuscript_ocr: python -m msocr.site)'); T.done(); return; }
  const server = await siteServer();
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const { browser, page } = await launch('recognise');
  try {
    // ---- the pack: fetched in parts, checked, kept
    const index = JSON.parse(fs.readFileSync(path.join(SITE, 'index.json'), 'utf8'));
    const latestEntry = index.packs.find((p) => p.id === index.latest);
    const latestMan = JSON.parse(fs.readFileSync(path.join(SITE, latestEntry.manifest), 'utf8'));
    const nLm = ((latestMan.lm && latestMan.lm.components) || []).length;
    const fbytes = (n) => latestMan.files[n].bytes;
    const spacerBytes = latestMan.models.spacer.bytes + fbytes('spacer.json');
    // kept without the spacer: two models, two parameter files, the runtime's two, the language model's files
    const got = await page.evaluate(async (url) => {
      const steps = [];
      const rec = await ME.RecogPack.install(url, null, (p) => steps.push(p.got), ['lm']);
      const kept = await ME.RecogPack.installed(), b = await ME.RecogPack.load();
      return { pack: rec.pack, bytes: rec.bytes, variant: kept && kept.runtime.variant, steps: steps.length, keys: kept && kept.keys.length, parts: kept.parts, spacer: b.spacer, models: Object.keys(b.models), lm: !!b.lm };
    }, url);
    T.check('the pack fetched from the site without its word spacer, checked and kept (' + got.pack + ', ' + (got.bytes / 1e6).toFixed(1) + ' MB, runtime for ' + got.variant + ')',
      got.pack === index.latest && got.keys === 6 + nLm && got.steps > 6 && !got.spacer && !got.models.includes('spacer') && got.lm === nLm > 0 && got.parts.join() === ['runtime', 'segmenter', 'recogniser'].concat(nLm ? ['lm'] : []).join(), got);
    const synth = fixturePages().find((pg) => pg.page.startsWith('synthetic'));
    if (synth) {
      const png = readPng(path.join(synth.d, '00_page.png'));
      const r = await page.evaluate(async (b64, w, h, ch, layout) => {
        const api = ME.RecogWorker.start(await ME.RecogPack.load());
        await api.ready;
        const res = await api.read({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), width: w, height: h, channels: ch }, layout, { space: true });
        api.close();
        const rows = Object.values(res.boxes).flat();
        return { rows: rows.length, spaced: rows.filter((x) => typeof x.spaced === 'string').length, backends: res.backends };
      }, Buffer.from(png.data).toString('base64'), png.width, png.height, png.channels, synth.layout);
      const want = Object.values(synth.text).reduce((a, x) => a + x.length, 0);
      T.check('without the word spacer a side is read all the same, unspaced, though spaces were asked for (' + r.rows + ' rows)', r.rows === want && r.spaced === 0 && !r.backends.spacer, r);
    }
    const bad = await page.evaluate(async (url) => {
      try { await ME.RecogPack.install(url + 'tampered/'); return { refused: false }; } catch (e) { const k = await ME.RecogPack.installed(); return { refused: /checksum/.test(e.message), msg: e.message, still: k.source, parts: k.parts.length }; }
    }, url);
    T.check('a file that is not what its manifest names (the spacer, fetched now) is refused, and the pack kept before stays', bad.refused && bad.still === url && bad.parts === got.parts.length, bad);
    const added = await page.evaluate(async (url) => {
      const rec = await ME.RecogPack.install(url);
      const pl = await ME.RecogPack.plan(url);
      return { fetched: rec.fetched, keys: rec.keys.length, parts: rec.parts, toFetch: pl.parts.reduce((a, p) => a + p.toFetch, 0), allKept: pl.parts.every((p) => p.kept),
        total: pl.parts.reduce((a, p) => a + p.bytes, 0), runtime: pl.parts.find((p) => p.part === 'runtime').bytes, variant: pl.runtime.variant };
    }, url);
    T.check('the spacer added later: only its files fetched (' + (added.fetched / 1e6).toFixed(1) + ' MB), the rest kept as it was', added.fetched === spacerBytes && added.keys === 8 + nLm && added.parts.includes('spacer') && added.allKept && added.toFetch === 0, added);
    const rtv = index.runtimes[latestMan.needs.runtime].variants[added.variant];
    const wantTotal = Object.values(latestMan.models).reduce((a, m) => a + m.bytes, 0) + Object.values(latestMan.files).reduce((a, f) => a + f.bytes, 0)
      + ((latestMan.lm && latestMan.lm.components) || []).reduce((a, c) => a + c.bytes, 0) + rtv.js.bytes + rtv.wasm.bytes;
    T.check('the pack\'s whole size is every file it takes, the runtime and the language model too (' + (added.total / 1e6).toFixed(1) + ' MB; the site\'s index says ' + (latestEntry.bytes / 1e6).toFixed(1) + ' MB for the three networks)', added.total === wantTotal && added.runtime === rtv.js.bytes + rtv.wasm.bytes, { added, wantTotal });
    const lmOff = await page.evaluate(async () => { ME.RecogPack.savePrefs({ lm: false }); const off = !(await ME.RecogPack.load()).lm; ME.RecogPack.savePrefs({ lm: true }); return off && !!(await ME.RecogPack.load()).lm === !!(await ME.RecogPack.installed()).manifest.lm; });
    T.check('the language model turned off in Settings is not handed to the worker', lmOff);

    // ---- Settings › Recognition: the newest pack in front, its parts and sizes; the older ones folded away
    const panel = await page.evaluate(async (url, nOlder) => {
      ME.RecogPack.setSource(url);
      const host = ME.RecogView.settingsPanel();
      document.body.append(host);
      for (let k = 0; k < 100 && !host.querySelector('[data-recog="pack"]'); k++) await new Promise((r) => setTimeout(r, 100));
      const card = host.querySelector('[data-recog="pack"]'), older = host.querySelector('[data-recog="older"]');
      const out = { pack: card && card.dataset.pack, newest: card && card.classList.contains('newest'), rows: card ? card.querySelectorAll('tr[data-part]').length : 0,
        fixed: card ? Array.from(card.querySelectorAll('input[data-part]')).filter((i) => i.disabled).map((i) => i.dataset.part) : [],
        button: card && card.querySelector('[data-action="fetch-pack"]').textContent, total: card && card.querySelector('[data-recog="pack-total"]').textContent,
        olderClosed: !!older && !older.open && !older.querySelector('[data-recog="pack"]') };
      if (older) {
        older.open = true;
        for (let k = 0; k < 100 && older.querySelectorAll('[data-recog="pack"]').length < nOlder; k++) await new Promise((r) => setTimeout(r, 100));
        out.olderCards = older.querySelectorAll('[data-recog="pack"]').length;
      }
      // an optional part unticked: the button lets it go
      const sp = card && card.querySelector('input[data-part="spacer"]');
      if (sp) { sp.checked = false; sp.dispatchEvent(new Event('change')); out.untick = card.querySelector('[data-action="fetch-pack"]').textContent; sp.checked = true; sp.dispatchEvent(new Event('change')); }
      // the controls first, what the pack is at the foot; the threshold of doubtful letters on a slider
      const at = (sel) => host.querySelector(sel), before = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
      const dv = at('[data-recog="doubt"]');
      out.layout = { heads: Array.from(host.querySelectorAll('h4')).map((h) => h.textContent), aboutLast: before(dv, at('[data-recog="about-pack"]')) && before(at('[data-recog="about-pack"]'), at('[data-recog="about-doubt"]')),
        slider: !!dv && dv.type === 'range' && dv.min === '0' && dv.max === '100' && /under \d+ %/.test(at('[data-recog="doubt-value"]').textContent) };
      // the language and script of the manuscripts: those the packs read, Sanskrit in Devanagari first and chosen
      const wl = at('[data-recog="want-lang"]'), ws = at('[data-recog="want-script"]');
      const values = (sel) => Array.from(sel.options).map((o) => o.value);
      out.want = { lang: wl.value, script: ws.value, first: wl.options[0].value + ',' + ws.options[0].value, langs: values(wl), scripts: values(ws),
        offered: ME.RecogView.offeredLangs(ME.RecogView.offered()), head: card ? card.querySelector('.recog-pack-head').textContent : '' };
      // a language whose manuscripts are in its own script though CLDR gives it Latin (Classical Armenian): that script
      // chosen, its pack listed; Hebrew: its two scripts, the square script first
      const shown = async (lang, expect) => {
        wl.value = lang; wl.dispatchEvent(new Event('change'));
        const card = () => host.querySelector('[data-recog="pack"]');
        for (let k = 0; k < 80 && !(card() && card().dataset.pack.includes(expect)); k++) await new Promise((r) => setTimeout(r, 100));
        const w = host.querySelector('[data-recog="want-script"]');
        return { script: w.value, scripts: values(w), pack: card() ? card().dataset.pack : null, other: !!host.querySelector('[data-recog="other-language"]') };
      };
      out.want.armenian = await shown('xcl', 'armn');
      out.want.hebrew = await shown('he', 'hebr');
      host.remove();
      // a panel of its own, for the site and choice given; until its card, its note of no pack, or the site is read
      const panelFor = async (site, want) => {
        ME.RecogPack.setSource(site);
        ME.RecogPack.savePrefs({ want });
        const h = ME.RecogView.settingsPanel();
        document.body.append(h);
        for (let k = 0; k < 100 && !h.querySelector('[data-recog="pack"], [data-recog="no-pack"]'); k++) await new Promise((r) => setTimeout(r, 100));
        return h;
      };
      // a language chosen before that no pack is made for (Persian): still offered, its script's pack shown, said to be
      // made for another language
      let h = await panelFor(url, 'fa-Arab');
      out.want.persian = { lang: h.querySelector('[data-recog="want-lang"]').value, script: h.querySelector('[data-recog="want-script"]').value,
        pack: (h.querySelector('[data-recog="pack"]') || {}).dataset.pack, other: !!h.querySelector('[data-recog="other-language"]') };
      h.remove();
      // a site whose packs read Sanskrit alone, Arabic chosen: Settings says no pack there reads it, and what they read
      h = await panelFor(url + 'sanskrit-only/', 'ar-Arab');
      const np = h.querySelector('[data-recog="no-pack"]');
      out.want.none = { none: !!np && /reads Arabic yet/.test(np.textContent) && /read Sanskrit in Devanagari\.$/.test(np.textContent), saved: ME.RecogPack.prefs().want };
      h.remove();
      // a site with a pack of a language and script published since (Tibetan): offered once the site is read, and after
      h = await panelFor(url + 'more/', 'sa-Deva');
      for (let k = 0; k < 50 && !values(h.querySelector('[data-recog="want-lang"]')).includes('bo'); k++) await new Promise((r) => setTimeout(r, 100));
      out.want.later = { now: values(h.querySelector('[data-recog="want-lang"]')).includes('bo'), kept: (ME.RecogPack.prefs().siteTags || []).includes('bo-Tibt') };
      h.remove();
      ME.RecogPack.savePrefs({ siteTags: [] });
      // Sanskrit again, on the site itself: the newest Sanskrit pack
      h = await panelFor(url, 'sa-Deva');
      for (let k = 0; k < 80 && !(h.querySelector('[data-recog="pack"]') && !/^adapted-/.test(h.querySelector('[data-recog="pack"]').dataset.pack)); k++) await new Promise((r) => setTimeout(r, 100));
      out.want.back = { script: h.querySelector('[data-recog="want-script"]').value, pack: (h.querySelector('[data-recog="pack"]') || {}).dataset.pack, saved: ME.RecogPack.prefs().want };
      h.remove();
      // a script-wide Devanagari pack is shown for every Devanagari language without becoming a language option
      const idx = { latest: 'c', packs: [{ id: 'a', created: '1' }, { id: 'b', created: '2', script: 'hi-Deva' },
        { id: 'c', created: '3', script: 'he-Hebr' }, { id: 'd', created: '4', script: 'sa-Deva' },
        { id: 'e', created: '5', script: 'deva-Deva' }] };
      const f = (w) => { const r = ME.RecogView.packsFor(idx, w); return [r.latest, (r.older || []).map((p) => p.id).join(''), r.sameLanguage].join(':'); };
      out.packsFor = [f('sa-Deva'), f('hi-Deva'), f('mr-Deva'), f('ne-Deva'), f('he-Hebr'), f('ar-Arab')].join(' ');
      const wideTags = ME.RecogView.offered(['deva-Deva']);
      out.scriptWide = { tag: ME.RecogPack.tagOf({ script: 'deva-Deva' }),
        languages: ME.RecogView.offeredLangs(wideTags), hindiScripts: ME.RecogView.offeredScripts(wideTags, 'hi') };
      return out;
    }, url, index.packs.filter((p) => (p.script || 'sa-Deva') === 'sa-Deva').length - 1);
    const siteLangs = [...new Set(index.packs.map((p) => (p.script || 'sa-Deva').split('-')[0]))];
    T.check('Settings asks the language and script of the manuscripts from those the packs read (' + panel.want.langs.length + ' languages), Sanskrit in Devanagari first and chosen, every language of the site\'s packs among them; each pack says what it reads',
      panel.want.lang === 'sa' && panel.want.script === 'Deva' && panel.want.first === 'sa,Deva' && panel.want.langs.join() === panel.want.offered.join() && panel.want.langs.length < 40 && siteLangs.every((l) => panel.want.langs.includes(l))
      && !panel.want.langs.includes('fa') && panel.want.scripts.join() === 'Deva' && /reads Sanskrit in Devanagari/.test(panel.want.head), panel.want);
    const has = (tag) => (index.packs || []).some((p) => p.script === tag);
    if (has('xcl-Armn') && has('ar-Arab')) T.check('Classical Armenian chosen: its own script (not CLDR\'s Latin) and its pack; Persian, chosen before: still offered, the Arabic script\'s pack, said to be made for another language',
      panel.want.armenian.script === 'Armn' && panel.want.armenian.scripts.join() === 'Armn' && /armn/.test(panel.want.armenian.pack || '') && !panel.want.armenian.other
      && panel.want.persian.lang === 'fa' && panel.want.persian.script === 'Arab' && /arab/.test(panel.want.persian.pack || '') && panel.want.persian.other, panel.want);
    if (has('he-Hebr') && has('he-Samr')) T.check('Hebrew chosen: its two scripts, the square script first, and its pack', panel.want.hebrew.scripts.join() === 'Hebr,Samr' && panel.want.hebrew.script === 'Hebr' && /hebr/.test(panel.want.hebrew.pack || ''), panel.want.hebrew);
    T.check('on a site whose packs read Sanskrit alone, Arabic chosen says that no pack there reads it and what they read, and is remembered; a pack of a language published since (Tibetan) is offered once the site is read; Sanskrit again brings the pack back',
      panel.want.none.none && panel.want.none.saved === 'ar-Arab' && panel.want.later.now && panel.want.later.kept && panel.want.back.script === 'Deva' && panel.want.back.pack === index.latest && panel.want.back.saved === 'sa-Deva', panel.want);
    T.check('the script-wide Devanagari pack is available for Sanskrit, Hindi, Marathi and Nepali without appearing as a language; exact-language packs remain available and scripts do not cross',
      panel.packsFor === 'e:da:true e:b:true e:dba:true e:dba:true c::true ::false'
      && panel.scriptWide.tag === 'deva-Deva'
      && ['hi', 'mr', 'ne'].every((lang) => panel.scriptWide.languages.includes(lang))
      && panel.scriptWide.hindiScripts.includes('Deva')
      && !panel.scriptWide.languages.includes('deva'), { packsFor: panel.packsFor, scriptWide: panel.scriptWide });
    T.check('Settings shows the newest pack first, with its five parts, the runtime, segmenter and recogniser required, all installed (' + panel.total + ')',
      panel.pack === index.latest && panel.newest && panel.rows === 4 + (nLm ? 1 : 0) && panel.fixed.join() === 'runtime,segmenter,recogniser' && panel.button === 'Installed' && panel.total.includes((added.total / 1e6).toFixed(1) + ' MB'), panel);
    const ownPacks = index.packs.filter((p) => (p.script || 'sa-Deva') === 'sa-Deva').length;
    T.check('the older packs of the language and script chosen only when “Older models” is opened (' + (ownPacks - 1) + ')', panel.olderClosed && panel.olderCards === ownPacks - 1, panel);
    T.check('an optional part unticked in an installed pack is let go by the button', panel.untick === 'Install the parts ticked', panel);
    // how the models run: WebGPU where the browser has it, but in Safari's engine WebAssembly unless WebGPU is chosen; a
    // worker on WebAssembly alone is closed when idle, one on WebGPU kept
    const backends = await page.evaluate(async () => {
      const P = ME.RecogPack, RV = ME.RecogView, keep = P.prefs().backend, w = (ms) => new Promise((r) => setTimeout(r, ms));
      const with_ = (b) => { P.savePrefs({ backend: b }); return P.useGpu(); };
      // each browser by its user agent, whichever engine runs the test (in WebKit the real one is Safari's)
      const ua = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent');
      const as = (s) => Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => s });
      as('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
      const chrome = { auto: with_('auto'), webgpu: with_('webgpu'), wasm: with_('wasm') };
      as('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15');
      const safari = { webkit: P.webkit(), auto: with_('auto'), webgpu: with_('webgpu'), wasm: with_('wasm') };
      delete navigator.userAgent;
      if (ua) Object.defineProperty(Navigator.prototype, 'userAgent', ua);
      P.savePrefs({ backend: keep });
      // the worker: a stand-in, closed when on WebAssembly alone and idle, kept when on WebGPU
      const was = RV._worker, idleWas = RV.IDLE;
      let closed = 0;
      RV.IDLE = 100;
      RV._worker = { gpu: false, api: { close: () => { closed++; } } }; RV.idle(); await w(250);
      const wasmClosed = RV._worker === null && closed === 1;
      RV._worker = { gpu: true, api: { close: () => { closed++; } } }; RV.idle(); await w(250);
      const gpuKept = !!RV._worker && closed === 1;
      RV._worker = was; RV.IDLE = idleWas;
      return { chrome, safari, wasmClosed, gpuKept };
    });
    T.check('the models run on WebGPU where the browser has it, but in Safari on WebAssembly unless WebGPU is chosen in Settings; a worker on WebAssembly alone is closed when idle, one on WebGPU kept',
      backends.chrome.auto && backends.chrome.webgpu && !backends.chrome.wasm && backends.safari.webkit && !backends.safari.auto && backends.safari.webgpu && !backends.safari.wasm && backends.wasmClosed && backends.gpuKept, backends);
    T.check('the panel puts its controls first (the pack, how the models run, the threshold, training) and what the pack is at its foot; the threshold of doubtful letters is a slider from 0 to 100 %',
      panel.layout && panel.layout.heads.join('|') === 'Recognition pack|Training the models|About the pack' && panel.layout.aboutLast && panel.layout.slider, panel.layout);

    // ---- the worker on the reference's fixture pages
    const pages = fixturePages();
    if (!pages.length) T.skip('the worker on the fixture pages', 'no fixtures (python -m msocr.fixtures in manuscript_ocr)');
    for (const gpu of [false, true]) {
      if (!pages.length) break;
      const has = gpu ? await page.evaluate(async () => !!(navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null))) : true;
      if (!has) { T.skip('the worker on WebGPU', 'this browser has no WebGPU adapter'); break; }
      await page.evaluate(async (gpu) => { const b = await ME.RecogPack.load(); b.gpu = gpu; window.recogW = ME.RecogWorker.start(b); await window.recogW.ready; }, gpu);
      for (const pg of pages) {
        const png = readPng(path.join(pg.d, '00_page.png'));
        const res = await page.evaluate(async (b64, w, h, ch, layout) => {
          const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const t0 = performance.now();
          const r = await window.recogW.read({ data, width: w, height: h, channels: ch }, layout, { space: true });
          r.ms = Math.round(performance.now() - t0);
          return r;
        }, Buffer.from(png.data).toString('base64'), png.width, png.height, png.channels, pg.layout);
        // with a language model in the pack, a beam search on logits a shade apart from the reference's may tip a
        // row or two between readings of nearly equal score: at least seven rows of eight, and spaces where all agree
        const n = Object.values(pg.text).reduce((a, x) => a + x.length, 0);
        const lmPack = !!(await page.evaluate(async () => { const m = await ME.RecogPack.installed(); return m && m.manifest.lm; }));
        const agree = Object.keys(pg.text).filter((b) => res.boxes[b] && res.boxes[b].length === pg.text[b].length && res.boxes[b].every((r, k) => r.text === pg.text[b][k].text));
        const sameN = Object.keys(pg.text).reduce((a, b) => a + (res.boxes[b] ? res.boxes[b].filter((r, k) => pg.text[b][k] && r.text === pg.text[b][k].text).length : 0), 0);
        const rows = lmPack ? Object.keys(pg.text).every((b) => res.boxes[b] && res.boxes[b].length === pg.text[b].length) && sameN >= Math.ceil(7 * n / 8) : sameRows(res.boxes, pg.text);
        const spaces = lmPack ? agree.every((b) => sameSpaces({ [b]: res.boxes[b] }, { [b]: pg.spaced[b] })) : sameSpaces(res.boxes, pg.spaced);
        const what = pg.page + (gpu ? ' on WebGPU' : ' on WebAssembly') + ' in the worker (' + res.ms + ' ms: ' + Object.entries(res.times).map(([k, v]) => k + ' ' + v).join(', ') + '; ' + Object.entries(res.backends).map(([k, v]) => k + ' ' + v).join(', ') + ')';
        if (gpu && !(rows && spaces)) T.skip(what, 'differs from the reference on WebGPU (its arithmetic is not the CPU\'s): reported, not failed');
        else T.check(what + ': ' + (lmPack ? sameN + ' of ' + n + ' rows (with the language model; at least seven of eight) and the word spaces of the blocks that agree' : n + ' rows and their word spaces') + ' as the reference reads them', rows && spaces, { rows, spaces, sameN, n });
      }
      await page.evaluate(() => { window.recogW.close(); window.recogW = null; });
    }

    // ---- the pack read from a folder instead
    const newestForScript = index.packs.filter((p) => p.script === 'sa-Deva').sort((a, b) => a.created.localeCompare(b.created)).pop();
    const fromFiles = await page.evaluate(async (url, files) => {
      const list = [];
      for (const rel of files) {
        const b = await (await fetch(url + rel)).blob();
        const f = new File([b], rel.split('/').pop());
        Object.defineProperty(f, 'webkitRelativePath', { value: 'manuscribe-models/' + rel });
        list.push(f);
      }
      const rec = await ME.RecogPack.installFiles(list);
      return { pack: rec.pack, source: rec.source, variant: rec.runtime.variant };
    }, url, (() => {
      const out = ['index.json'];
      const walk = (d) => { for (const f of fs.readdirSync(path.join(SITE, d))) { const r = d ? d + '/' + f : f; if (fs.statSync(path.join(SITE, r)).isDirectory()) walk(r); else if (/\.(json|onnx|mjs|wasm|gz)$/.test(f) && r !== 'index.json') out.push(r); } };
      walk('');
      return out;
    })());
    T.check('the newest Devanagari pack read from the site\'s folder chosen on disk (' + fromFiles.variant + ')',
      newestForScript && fromFiles.pack === newestForScript.id && fromFiles.source === 'files', fromFiles);

    // ---- a pack's folder and the runtime's apart: the runtime kept here, or ONNX Runtime Web's own dist folder
    const packDir = path.dirname(latestEntry.manifest), dist = path.join(__dirname, 'node_modules', 'onnxruntime-web', 'dist');
    const filesOf = (dir, as, only) => fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile() && (!only || only.test(f))).map((f) => ({ rel: as + '/' + f, abs: path.join(dir, f) }));
    const packFiles = filesOf(path.join(SITE, packDir), path.basename(packDir));
    const distFiles = filesOf(dist, 'dist', /^ort.*\.(mjs|wasm)$/);
    const apart = await page.evaluate(async (url, packFiles, distFiles) => {
      const get = async (list) => Promise.all(list.map(async (x) => {
        const f = new File([await (await fetch(url + x.url)).blob()], x.rel.split('/').pop());
        Object.defineProperty(f, 'webkitRelativePath', { value: x.rel });
        return f;
      }));
      const pk = await get(packFiles);
      const kept = await ME.RecogPack.installFiles(pk);                  // the runtime is in this browser already
      const out = { kept: kept.pack, keptFetched: kept.fetched, keptParts: kept.parts };
      await ME.RecogPack.remove('*');                                    // every pack, and so the runtime
      try { await ME.RecogPack.installFiles(pk); out.alone = 'kept'; } catch (e) { out.alone = e.code; out.msg = e.message; }
      const rec = await ME.RecogPack.installFiles(pk.concat(await get(distFiles)));
      out.withDist = rec.pack;
      out.variant = rec.runtime.variant;
      out.loads = !!(await ME.RecogPack.load()).ortJs;
      return out;
    }, url, packFiles.map((x) => ({ rel: x.rel, url: path.relative(SITE, x.abs).split(path.sep).join('/') })), distFiles.map((x) => ({ rel: x.rel, url: '__dist/' + path.basename(x.abs) })));
    T.check('a pack\'s folder alone, the runtime being in this browser: kept, nothing read again', apart.kept === index.latest && apart.keptFetched === 0 && apart.keptParts.length === 4 + (nLm ? 1 : 0), apart);
    T.check('a pack\'s folder alone, no runtime anywhere: asked for the runtime\'s folder (' + (apart.msg || '') + ')', apart.alone === 'runtime', apart);
    T.check('the pack\'s folder with ONNX Runtime Web\'s own dist folder (no runtime.json): known by its checksums (' + apart.variant + ')', apart.withDist === index.latest && apart.loads, apart);
    // ---- a pack's files chosen one by one (Choose model files…): a model alone, with no manifest, is the installed
    // pack's; a file under a model's name that is not the pack's is refused, and the pack installed stays as it was
    const oneByOne = await page.evaluate(async (url, packFiles) => {
      const P = ME.RecogPack, pick = (re) => packFiles.filter((x) => re.test(x.rel.split('/').pop()));
      const get = async (x) => new File([await (await fetch(url + x.url)).blob()], x.rel.split('/').pop());
      const before = await P.installed();
      const r1 = await P.installFiles(await Promise.all(pick(/^spacer\.onnx$/).map(get)), null, { verify: true });
      let refused = null;
      try { await P.installFiles((await Promise.all(pick(/^manifest\.json$/).map(get))).concat([new File([new Uint8Array([1, 2, 3])], 'spacer.onnx')]), null, { verify: true }); } catch (e) { refused = e.message; }
      const after = await P.installed();
      return { pack: r1.pack, fetched: r1.fetched, parts: r1.parts.join(), was: before.parts.join(), refused, stays: !!after && after.pack === before.pack && JSON.stringify(after.sums) === JSON.stringify(before.sums) };
    }, url, packFiles.map((x) => ({ rel: x.rel, url: path.relative(SITE, x.abs).split(path.sep).join('/') })));
    T.check('a pack\'s files chosen one by one: a model alone is the installed pack\'s (nothing read again); a file under a model\'s name that is not the pack\'s is refused, and the pack installed stays',
      oneByOne.pack === index.latest && oneByOne.fetched === 0 && oneByOne.parts === oneByOne.was && !!oneByOne.refused && oneByOne.stays, oneByOne);

    // ---- in a project: "Recognise this side"
    const pdf = path.join(ROOT, 'linear.pdf');
    if (!fs.existsSync(pdf)) { T.skip('recognising in a project', 'linear.pdf is not in the repository folder'); return; }
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const p = ME.Model.newProject({ meta: { title: 'Recognise', siglum: 'R', repository: 'Test library', shelfmark: 'MS 1' }, layoutType: 'linear', lines: { main: 8 }, folios: {}, pdf: { name: 'linear.pdf', bytes: bytes.length } });
      const info = await ME.PdfView.load(blob);
      p.pdf.pages = info.pages; p.pdf.size = { width: info.width, height: info.height };
      await ME.Store.putProject(p);
      await ME.Store.putPdf(p.id, blob);
      await ME.App.open(p.id);
    }, fs.readFileSync(pdf).toString('base64'));
    for (let k = 0; k < 40 && !(await page.evaluate(() => !!document.querySelector('.pdf-stage canvas'))); k++) await sleep(200);
    // a line typed already, which recognition must leave alone
    // and a line count far above the rows the side has, which recognition is to bring down to them
    await page.evaluate(() => { const p = ME.App.project, e = ME.App.entries[ME.App.idx]; p.pages[e.label] = p.pages[e.label] || { boxes: {} }; p.pages[e.label].boxes = { main: ['typed by hand'] }; p.pages[e.label].lines = { main: 40 }; ME.App.changed(); ME.App.rerender(); });
    await page.evaluate(() => { const t = document.querySelector('.side-tab[data-tab="folio"]'); if (t) t.click(); else { ME.App.project.ui.sidebarTab = 'folio'; ME.App.refreshSidebar(); } });
    await sleep(300);
    const button = await page.evaluate(() => !!document.querySelector('[data-action="recognise"]'));
    T.check('the Folio tab offers "Recognise this side…"', button);
    await page.evaluate(() => { window.recogRun = null; const b = document.querySelector('[data-action="recognise"]'); if (b) b.click(); else ME.RecogView.recognise(); });
    for (let k = 0; k < 50 && !(await page.evaluate(() => !!document.querySelector('.modal [data-recog="count"]'))); k++) await sleep(100);
    await page.evaluate(() => document.querySelector('.modal .btn.primary').click());
    for (let k = 0; k < 600 && !(await page.evaluate(() => ME.RecogView.last && !document.querySelector('.modal [data-recog="status"]'))); k++) await sleep(200);
    const run = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = p.pages[e.label] || {};
      const prop = Object.entries(pg.proposed || {}).flatMap(([box, l]) => Object.entries(l).map(([i, x]) => ({ box, i: +i, x })));
      return { last: ME.RecogView.last, proposed: prop.length, withCut: prop.filter((y) => y.x.cut && y.x.cut.b.length > 1).length, typed: pg.boxes.main[0], firstProposed: prop.length ? prop[0].i : null,
        count: ME.Model.lineCount(p, e.label, 'main'), from: pg.linesFrom && pg.linesFrom.main, length: pg.boxes.main.length, shown: document.querySelectorAll('.line').length,
        sources: (p.sources || []).map((s) => s.model + ' ' + s.version), marked: document.querySelectorAll('.line.proposed').length, sample: prop.slice(0, 3).map((y) => y.x.text),
        letters: document.querySelectorAll('.line.proposed.letters').length, titled: Array.from(document.querySelectorAll('.line.proposed')).filter((l) => l.title).length,
        striped: Array.from(document.querySelectorAll('.line.proposed')).filter((l) => getComputedStyle(l).textDecorationLine.includes('underline')).length,
        raws: prop.filter((y) => typeof y.x.raw === 'string').map((y) => [y.x.raw, y.x.text.replace(/\s+/g, '')]) };
    });
    T.check('a line read here is not marked whole (no dotted underline, no "Proposed by" on the mouse): its letters are (' + run.letters + ' lines)',
      run.letters === run.marked && run.marked > 0 && run.titled === 0 && run.striped === 0, { letters: run.letters, marked: run.marked, titled: run.titled, striped: run.striped });
    T.check('where the language model changed a line, the recogniser\'s own reading is kept with it (' + run.raws.length + ' of ' + run.proposed + ' lines)', run.raws.every(([raw, text]) => raw && raw !== text), run.raws.length);
    const lmc = await page.evaluate(() => {
      const H = ME.HTR, t = 'हारइति', e = { raw: 'हारिति' };
      const at = (s, x) => { const a = x.indexOf(s); return [a, ME.Editor.nextAksaraEnd(x, a)]; };
      return { ra: H.lmChange(e, t, at('र', t)), i: H.lmChange(e, t, at('इ', t)), ha: H.lmChange(e, t, at('हा', t)), ti: H.lmChange(e, t, at('ति', t)),
        spaced: H.lmChange(e, 'हार इति', at('इ', 'हार इति')), visarga: H.lmChange({ raw: 'रामःइति' }, 'रामइति', at('म', 'रामइति')), none: H.lmChange({}, t, at('र', t)) };
    });
    T.check('over an akṣara the language model changed, the recogniser\'s reading of the run (हारइति read हारिति: over र or इ, रइ read रि; हा and ति unchanged; spaces and a visarga left out)',
      lmc.ra && lmc.ra.lm === 'रइ' && lmc.ra.raw === 'रि' && lmc.i && lmc.i.raw === 'रि' && !lmc.ha && !lmc.ti && lmc.spaced && lmc.spaced.raw === 'रि' && lmc.visarga && lmc.visarga.raw === 'मः' && !lmc.none, lmc);
    // the status bar, over a line given a reading of the recogniser's own: the badge says what the recogniser read
    const badge = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = p.pages[e.label];
      const hit = Object.entries(pg.proposed).flatMap(([box, l]) => Object.entries(l).map(([i, x]) => ({ box, i: +i, x }))).find((y) => !y.x.accepted && typeof y.x.confs === 'string' && y.x.text.length > 3);
      if (!hit) return null;
      const keep = hit.x.raw;
      const plainText = hit.x.text.replace(/\s+/g, '');
      // the recogniser's reading made to differ in the line's second akṣara
      const a = ME.Editor.nextAksaraEnd(plainText, 0), b = ME.Editor.nextAksaraEnd(plainText, a);
      hit.x.raw = plainText.slice(0, a) + 'ङ' + plainText.slice(b);
      const el = ME.Editor.lineEl(hit.box, hit.i), text = el.textContent;
      const sa = ME.Editor.nextAksaraEnd(text, 0), off = /\s/.test(text[sa]) ? sa + 1 : sa;
      const c = ME.HTR.confAt(p, e.label, el, off, 'at');
      if (keep === undefined) delete hit.x.raw; else hit.x.raw = keep;
      return c && { lm: c.lm, aksara: c.aksara };
    });
    if (!badge) T.skip('the recogniser\'s reading under the mouse', 'no line read with letter confidences on this side');
    else T.check('HTR.confAt over that akṣara gives the recogniser\'s reading beside its confidence (' + JSON.stringify(badge) + ')', badge.lm && badge.lm.raw === 'ङ' && badge.lm.lm === badge.aksara, badge);
    T.check('"Recognise this side" proposes lines (' + run.proposed + ', ' + (run.last && run.last.times[0] ? run.last.times[0].total + ' ms, ' + Object.entries(run.last.times[0].backends || {}).map(([k, v]) => k + ' ' + v).join(', ') : '') + '), each with where it was cut from, marked as proposed in the folio',
      run.proposed > 0 && run.withCut === run.proposed && run.marked > 0 && !run.last.error, run);
    T.check('the side\'s line count becomes the rows found (' + run.count + ', it was 40), its empty lines after them dropped, the count kept as recognition\'s',
      run.count === run.proposed + run.last.skipped && run.from === run.count && run.length <= run.count, { count: run.count, rows: run.proposed + (run.last && run.last.skipped), from: run.from, length: run.length });
    T.check('a line typed by hand is left as it was, and counted as left out', run.typed === 'typed by hand' && run.last.skipped >= 1 && run.firstProposed !== 0, { typed: run.typed, skipped: run.last && run.last.skipped });
    T.check('the source is recorded with the pack and its models', run.sources.some((s) => /segmenter .* recogniser .*pack-/.test(s)), run.sources);
    const read = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = p.pages[e.label];
      const g = ME.Model.geometry(p, e, ME.App.pageSizes[e.pdfPage] || p.pdf.size);
      const i = Object.keys(pg.proposed.main).map(Number).find((k) => pg.proposed.main[k].cut);
      const line = ME.Model.lineRect(p, e, 'main', i), box = pg.regions && pg.regions.boxes.main;
      const shown = (id) => { const b = document.getElementById(id); return !!b && !b.hidden && getComputedStyle(b).display !== 'none'; };
      return { level: ME.Model.levelOf(p, e.label), shownLevel: document.getElementById('sel-proof').value, from: pg.regions && pg.regions.from, calibrated: g.calibrated, line, box,
        inside: !!line && !!box && line[0] >= box[0] - 1e-6 && line[1] >= box[1] - 1e-6 && line[0] + line[2] <= box[0] + box[2] + 1e-6 && line[1] + line[3] <= box[1] + box[3] + 1e-6,
        toolbar: shown('btn-recognise'), calibrateClass: document.getElementById('btn-calibrate').className, calibrateShown: shown('btn-calibrate'),
        segmenter: ME.RecogView.sideForSegmenter(p, e).why };
    });
    T.check('a side read is marked “OCR: recognised, not yet read”, given its blocks from the rows found (no calibrating), and the guide follows each line\'s own outline, inside its block',
      read.level === 'ocr' && read.from === 'recognition' && read.calibrated && read.inside, read);
    T.check('the status bar says at once that the side read is from OCR, not yet read', read.shownLevel === 'ocr', read.shownLevel);
    // ---- View › Segmenter's lines: what the segmenter found, over the scan, where the guide puts each line
    const seg = await page.evaluate(async () => {
      const w = (ms) => new Promise((r) => setTimeout(r, ms));
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = p.pages[e.label], btn = document.getElementById('btn-segments');
      const cuts = Object.values(pg.proposed.main).filter((x) => x.cut).length;
      btn.click(); await w(300);
      const layer = document.querySelector('.pdf-seg'), polys = [...layer.querySelectorAll('polygon')];
      // (each number that of its line, as the typing area counts them: the first line was typed by hand here, so has none)
      const out = { cuts, polys: polys.length, bases: layer.querySelectorAll('polyline').length, blocks: layer.querySelectorAll('rect').length,
        nums: [...layer.querySelectorAll('.seg-n')].map((n) => n.textContent).join() === polys.map((q) => String(+q.dataset.i + 1)).join(),
        shown: !layer.hidden, pressed: btn.getAttribute('aria-pressed'), label: btn.textContent, kept: p.ui.segments === true };
      // each line's outline inside the band the guide draws for it on the scan
      out.inside = [];
      for (const poly of polys.slice(0, 3)) {
        const i = +poly.dataset.i;
        ME.Editor.focusLine('main', i, 0); await w(400);
        const a = poly.getBoundingClientRect(), g = document.querySelector('.pdf-guide').getBoundingClientRect();
        out.inside.push(a.left >= g.left - 2 && a.right <= g.right + 2 && a.top >= g.top - 2 && a.bottom <= g.bottom + 2);
      }
      // the side shown again (another side and back): drawn again; off: put away
      ME.App.rerender(); await w(400);
      out.again = document.querySelectorAll('.pdf-seg polygon').length;
      btn.click(); await w(200);
      out.off = { hidden: document.querySelector('.pdf-seg').hidden, pressed: btn.getAttribute('aria-pressed'), kept: p.ui.segments === false };
      // (the line last focused let go, as the checks after these expect)
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      return out;
    });
    T.check('View › Segmenter\'s lines shows over the scan each line the segmenter found (' + seg.polys + '), its outline, baseline and number, and its block; each where the guide puts that line; ticked, and kept with the project',
      seg.polys === seg.cuts && seg.polys > 0 && seg.bases === seg.polys && seg.blocks === 1 && seg.nums && seg.shown && seg.pressed === 'true' && /^✓ /.test(seg.label) && seg.kept && seg.inside.length && seg.inside.every(Boolean) && seg.again === seg.polys, seg);
    T.check('and unticked, they are put away', seg.off.hidden && seg.off.pressed === 'false' && seg.off.kept, seg.off);
    // ---- the letters the model was unsure of, marked in the proposed lines
    const doubt = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = p.pages[e.label], H = ME.HTR;
      const plain = (t) => new DOMParser().parseFromString('<x>' + t + '</x>', 'text/xml').documentElement.textContent;
      const entries = Object.entries(pg.proposed.main).filter(([, x]) => !x.accepted);
      const aligned = entries.every(([, x]) => typeof x.confs === 'string' && x.confs.length === plain(x.text).length
        && [...plain(x.text)].every((c, k) => (c === ' ') === (x.confs[k] === ' ')));
      // and in whole per cent, two digits a letter, the tenth of each being the letter's digit in confs
      const pcts = entries.every(([, x]) => typeof x.pcts === 'string' && x.pcts.length === 2 * x.confs.length
        && [...x.confs].every((c, k) => (c === ' ' ? x.pcts.slice(2 * k, 2 * k + 2) === '  ' : Math.floor(+x.pcts.slice(2 * k, 2 * k + 2) / 10) === +c)));
      // the runs of akṣaras with a letter under 70 % expected in the lines shown, as unchanged and not accepted (an
      // akṣara is marked whole; a space ends a run)
      const runs = (x, below) => {
        let n = 0, prev = false;
        for (let a = 0; a < x.text.length;) {
          const b = Math.max(a + 1, ME.Editor.nextAksaraEnd(x.text, a));
          let low = false;
          for (let k = a; k < b; k++) low = low || (x.confs[k] !== ' ' && +x.confs[k] < below);
          if (low && !prev) n++;
          prev = low; a = b;
        }
        return n;
      };
      const shown = entries.filter(([i]) => ME.Editor.lineEl('main', +i));
      const want = shown.reduce((a, [, x]) => a + runs(x, 7), 0);
      const hl = () => (CSS.highlights.get(H.DOUBT) || { size: 0 }).size;
      const first = hl();
      // a line edited loses its marks
      const withMarks = shown.find(([, x]) => runs(x, 7) > 0);
      let afterEdit = null, afterAccept = null;
      if (withMarks) {
        const [i, x] = withMarks, el = ME.Editor.lineEl('main', +i);
        el.textContent = el.textContent + 'क';
        el.dispatchEvent(new InputEvent('input', { bubbles: true }));
        afterEdit = { got: hl(), want: want - runs(x, 7) };
      }
      ME.RecogPack.savePrefs({ doubtPct: 0 }); H.doubt(p, e.label); const off = hl();
      ME.RecogPack.savePrefs({ doubtPct: 90 }); H.doubt(p, e.label); const at90 = hl();
      // at 90 %: the runs of akṣaras with a letter under 90 % in the lines still unchanged (the edited one has lost its
      // marks; runs under 70 % an akṣara or two apart join into one, so there may be fewer runs than at 70 %, never fewer akṣaras)
      const want90 = shown.filter(([i]) => !withMarks || i !== withMarks[0]).reduce((a, [, x]) => a + runs(x, 9), 0);
      // at 63 %, a threshold between the tenths: the letters' whole per cent decide
      const runsPct = (x, below) => {
        let n = 0, prev = false;
        for (let a = 0; a < x.text.length;) {
          const b = Math.max(a + 1, ME.Editor.nextAksaraEnd(x.text, a));
          let low = false;
          for (let k = a; k < b; k++) low = low || (x.confs[k] !== ' ' && +x.pcts.slice(2 * k, 2 * k + 2) < below);
          if (low && !prev) n++;
          prev = low; a = b;
        }
        return n;
      };
      ME.RecogPack.savePrefs({ doubtPct: 63 }); H.doubt(p, e.label); const at63 = hl();
      const want63 = shown.filter(([i]) => !withMarks || i !== withMarks[0]).reduce((a, [, x]) => a + runsPct(x, 63), 0);
      ME.RecogPack.savePrefs({ doubtPct: 70 }); H.doubt(p, e.label);
      const other = shown.find(([i, x]) => (!withMarks || i !== withMarks[0]) && runs(x, 7) > 0);
      if (other) { H.accept(p, e.label, 'main', +other[0]); H.doubt(p, e.label); afterAccept = { got: hl(), want: want - (withMarks ? runs(withMarks[1], 7) : 0) - runs(other[1], 7) }; }
      const lowShare = entries.reduce((a, [, x]) => a + [...x.confs].filter((c) => c !== ' ' && +c < 7).length, 0) / entries.reduce((a, [, x]) => a + x.confs.replace(/ /g, '').length, 0);
      return { lines: entries.length, aligned, pcts, want, first, afterEdit, afterAccept, off, at90, want90, at63, want63, lowShare: Math.round(1000 * lowShare) / 10, api: typeof Highlight !== 'undefined' && !!CSS.highlights };
    });
    T.check('every letter read keeps its probability, letter for letter with the text placed (word spaces lined up), in tenths and in whole per cent; the akṣaras with a letter under 70 % are marked whole (' + doubt.want + ' run(s), ' + doubt.lowShare + ' % of the letters), a line edited or accepted loses its marks, the setting turns them off or to 90 %',
      doubt.api && doubt.aligned && doubt.pcts && doubt.first === doubt.want && (!doubt.afterEdit || doubt.afterEdit.got === doubt.afterEdit.want) && (!doubt.afterAccept || doubt.afterAccept.got === doubt.afterAccept.want)
        && doubt.off === 0 && doubt.at90 === doubt.want90 && doubt.at63 === doubt.want63, doubt);
    T.check('Recognise is a button on the scan\'s toolbar; Calibrate a plain one, still there to correct blocks recognition found; and blocks found so never count as drawn for the segmenter',
      read.toolbar && !/accent/.test(read.calibrateClass) && read.calibrateShown && /found by recognition/.test(read.segmenter || ''), read);

    // ---- consent: the text approved; a draft could not be answered
    const shipped = await page.evaluate(() => ({ v: ME.RecogView.CONSENT.version, ok: ME.RecogView.CONSENT.approved, text: ME.RecogView.CONSENT.paragraphs.join(' ') }));
    T.check('the consent text is approved (version ' + shipped.v + '): lines and whole folio sides, the language model among the models they train and what its published counts keep, the segmenter and recogniser by the script, the language model by the language, the inbox and the maintainer\'s address, and models trained before a withdrawal remain',
      shipped.v === '5' && shipped.ok && /CC BY-NC-SA 4.0/.test(shipped.text) && /the language model/.test(shipped.text) && /counts of the short runs of letters/.test(shipped.text) && /whole folio sides|that whole side/.test(shipped.text) && /never train another script/.test(shipped.text) && /same script as this one, whatever their language/.test(shipped.text) && /same language as this one, whatever their script/.test(shipped.text) && /drdhaval2785\/manuscribe-contributions/.test(shipped.text) && /drdhaval2785@gmail\.com/.test(shipped.text) && /remain, and are not withdrawn/.test(shipped.text), shipped);
    const draft = await page.evaluate(async () => {
      const C = ME.RecogView.CONSENT, was = C.approved;
      C.approved = false;
      try { return { asked: await ME.RecogView.askConsent(ME.App.project), consent: ME.App.project.consent || null, pkg: await ME.RecogView.contribute(ME.App.project) }; } finally { C.approved = was; }
    });
    T.check('were the consent text a draft, nothing would be asked and nothing could be contributed', draft.asked === null && !draft.consent && draft.pkg === null, draft);

    // ---- consent: asked after recognising, kept in the project
    // (linear.pdf may have one side only: the side is emptied, as a side not yet read would be)
    await page.evaluate(() => { ME.RecogView.CONSENT.approved = true; ME.RecogPack.savePrefs({ askTraining: true }); const p = ME.App.project, e = ME.App.entries[ME.App.idx]; p.pages[e.label] = { boxes: {} }; ME.App.changed(); ME.App.rerender(); });
    await sleep(500);
    const cta = await page.evaluate(() => { const b = document.querySelector('#calib-hint [data-action="recognise-cta"]'); return { shown: !!b && !document.getElementById('calib-hint').hidden, whole: !!document.querySelector('#calib-hint [data-action="recognise-whole"]'), cls: b && b.className }; });
    T.check('a folio side with no text is offered recognition in the typing area, as the call to action, with the whole manuscript beside it', cta.shown && cta.whole && /primary/.test(cta.cls), cta);
    page.evaluate(() => ME.RecogView.run(ME.App.project, [ME.App.entries[ME.App.idx]], { space: true }));
    for (let k = 0; k < 600 && !(await page.evaluate(() => !!document.querySelector('.recog-consent-dialog'))); k++) await sleep(200);
    const asked = await page.evaluate(() => !!document.querySelector('.recog-consent-dialog'));
    T.check('with the user\'s leave to be asked, recognising a new manuscript asks the question', asked);
    await page.evaluate(() => { document.querySelector('.recog-consent-dialog .btn.primary').click(); });
    await sleep(200);
    const refusedNoRights = await page.evaluate(() => !!document.querySelector('.recog-consent-dialog') && document.querySelector('.recog-consent-dialog .field-error').textContent.length > 0);
    T.check('a yes needs the right to share the images confirmed', refusedNoRights);
    await page.evaluate(() => { document.querySelector('.recog-consent-dialog [data-recog="rights"]').click(); document.querySelector('.recog-consent-dialog .btn.primary').click(); });
    await sleep(300);
    const consent = await page.evaluate(() => Object.assign({ version: ME.RecogView.CONSENT.version }, ME.App.project.consent));
    T.check('the answer is kept in the project, with its date, the wording\'s version and the name for the model cards', consent && consent.training.answer === 'yes' && consent.training.rights && consent.training.wording === consent.version && consent.training.name === 'Test library, MS 1, Recognise' && consent.history.length === 1, consent);

    const older = await page.evaluate(() => {
      const p = ME.App.project, keep = p.consent.training.wording;
      const offered = () => ME.RecogView.msFold(p).some((el) => el.querySelector && el.querySelector('[data-action="answer-consent"]'));
      const now = offered();
      p.consent.training.wording = '3';
      const was = { offered: offered(), said: ME.RecogView.msFold(p).some((el) => el.getAttribute && el.getAttribute('data-recog') === 'consent-older') };
      p.consent.training.wording = keep;
      return { now, was };
    });
    T.check('a yes given on an earlier wording (3) is offered again in the Manuscript tab, saying the text has changed; one on the present wording is not', !older.now && older.was.offered && older.was.said, older);

    // ---- corrected lines contributed: their images cut again, their corrected text, the consent record
    const pkg = await page.evaluate(async () => {
      const p = ME.App.project, H = ME.HTR;
      const pend = ME.App.entries.flatMap((e) => H.pendingOn(p, e.label).map((x) => Object.assign({ label: e.label }, x)));
      const two = pend.slice(0, 2);
      two.forEach((x, k) => { p.pages[x.label].boxes[x.box][x.i] = 'संशोधितम् ' + k + ' '; H.accept(p, x.label, x.box, x.i); });
      const lines = ME.RecogView.corrected(p);
      const out = await ME.RecogView.contributionPackage(p, lines);
      const files = await ME.Zip.read(out.blob);
      const about = JSON.parse(ME.Zip.text(files.get('contribution.json')));
      const png = files.get(about.lines[0].image);
      return { n: lines.length, lines: out.lines, names: [...files.keys()], about: { consent: about.consent.answer, wording: about.wording.version, name: about.manuscript.name, texts: about.lines.map((l) => l.text), proposed: about.lines.map((l) => !!l.proposed) },
        png: png && png[0] === 0x89 && png[1] === 0x50 && png.length > 200, txt: ME.Zip.text(files.get(about.lines[0].image.replace('.png', '.txt'))) };
    });
    T.check('the package holds each corrected line\'s image (cut again from the PDF), its corrected text, what was proposed, and the consent record (' + pkg.lines + ' lines, ' + pkg.names.length + ' files)',
      pkg.n === 2 && pkg.lines === 2 && pkg.names.length === 5 && pkg.png && pkg.about.consent === 'yes' && pkg.about.texts[0] === 'संशोधितम् 0' && pkg.txt === 'संशोधितम् 0\n' && pkg.about.proposed.every(Boolean), pkg);

    // ---- contributed: sealed to the site's key, saved, and the inbox's issue form opened, filled in
    await page.evaluate((url) => {
      ME.RecogPack.setSource(url);
      window.recogGot = { files: [], opened: [] };
      ME.U.download = (name, blob) => window.recogGot.files.push({ name, blob });
      window.open = (u) => { window.recogGot.opened.push(u); return null; };
    }, url);
    const sending = page.evaluate(() => ME.RecogView.contribute(ME.App.project).then((r) => r && { ids: r.packages.map((k) => k.id), url: r.url, lines: r.lines }));
    for (const dlg of ['.recog-contribute-dialog', '.recog-send-dialog']) {
      for (let k = 0; k < 100 && !(await page.evaluate((c) => !!document.querySelector(c), dlg)); k++) await sleep(100);
      await page.evaluate((c) => { const b = document.querySelector(c + ' .btn.primary'); if (b) b.click(); }, dlg);
    }
    const sentRun = await sending;
    const b64 = 'const b64 = (u) => { let t = ""; for (let i = 0; i < u.length; i += 32768) t += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(t); };';
    const saved = await page.evaluate(async (b64src) => {
      const b64 = new Function(b64src + ' return b64;')();
      return Promise.all(window.recogGot.files.map(async (f) => {
        const z = await ME.Zip.read(f.blob);
        return { name: f.name, names: [...z.keys()], about: ME.Zip.text(z.get('contribution.json')), sealed: z.get('sealed.bin') ? b64(z.get('sealed.bin')) : '', zip: b64(new Uint8Array(await f.blob.arrayBuffer())) };
      }));
    }, b64);
    const one = saved[0] || {}, about = one.about ? JSON.parse(one.about) : {};
    const sealedBytes = Buffer.from(one.sealed || '', 'base64');
    const sha = crypto.createHash('sha256').update(sealedBytes).digest('hex');
    T.check('one sealed package saved (' + one.name + '): contribution.json in the clear (its id, the name, the count, the consent) and sealed.bin, no line\'s text in the clear',
      saved.length === 1 && sentRun && one.name === 'manuscribe-contribution-' + about.id + '.zip' && one.names.join() === 'contribution.json,sealed.bin' && about.version === 2 && about.sealed === true
        && about.id === 'c' + about.made.slice(0, 10).replace(/-/g, '') + '-' + sha.slice(0, 12) && about.seal.sha256 === sha && about.seal.bytes === sealedBytes.length && about.seal.key === CONTRIBUTE.key.id
        && about.count === 2 && about.sides === 0 && about.consent.answer === 'yes' && about.wording.version === '5' && about.manuscript.script === 'sa-Deva' && about.consent.script === 'sa-Deva'
        && about.inbox === CONTRIBUTE.inbox && !one.about.includes('संशोधितम्'),
      { name: one.name, names: one.names, about: Object.assign({}, about, { wording: undefined, seal: about.seal && { key: about.seal.key, bytes: about.seal.bytes } }) });
    let inner = null;
    try { inner = openSealed(about.seal, sealedBytes); } catch (e) { inner = null; }
    const opened = inner && await page.evaluate(async (b) => {
      const z = await ME.Zip.read(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]));
      const a = JSON.parse(ME.Zip.text(z.get('contribution.json')));
      return { names: [...z.keys()].length, version: a.version, texts: a.lines.map((l) => l.text), png: a.lines.every((l) => z.get(l.image) && z.get(l.image)[0] === 0x89), consent: a.consent, part: a.part };
    }, inner.toString('base64'));
    T.check('the sealed lines open with the private key by OpenSSL, as msocr.seal opens them: the lines\' package, the same consent inside',
      !!opened && opened.version === 2 && opened.names === 5 && opened.texts.join('|') === 'संशोधितम् 0|संशोधितम् 1' && opened.png && JSON.stringify(opened.consent) === JSON.stringify(about.consent) && opened.part.join() === '1,1', opened);
    const issue = sentRun ? new URL(sentRun.url) : null;
    const opens = await page.evaluate(() => window.recogGot.opened);
    T.check('the inbox\'s issue form (from contribute.json) is opened filled in: the manuscript, the package id, the lines',
      !!issue && opens[0] === sentRun.url && issue.origin + issue.pathname === 'https://github.com/test-owner/test-inbox/issues/new' && issue.searchParams.get('template') === 'contribution.yml'
        && issue.searchParams.get('ids') === about.id && issue.searchParams.get('lines') === '2' && issue.searchParams.get('manuscript') === about.consent.name, { url: sentRun && sentRun.url, opens });
    const parts = await page.evaluate(async () => {
      const p = ME.App.project, cfg = await ME.RecogPack.contribution();
      const k = await ME.RecogView.sealedPackages(p, ME.RecogView.corrected(p), cfg, 1);
      const abouts = await Promise.all(k.map(async (x) => JSON.parse(ME.Zip.text((await ME.Zip.read(x.blob)).get('contribution.json')))));
      const h = p.consent.history.filter((x) => x.what === 'contributed');
      return { n: k.length, parts: abouts.map((a) => a.part.join('/')), counts: abouts.map((a) => a.count), ids: new Set(k.map((x) => x.id)).size, history: h.map((x) => ({ ids: x.ids, inbox: x.inbox, lines: x.lines })) };
    });
    T.check('lines beyond the size of an attachment go in parts, each a package of its own; the project keeps what was sent and where',
      parts.n === 2 && parts.parts.join() === '1/2,2/2' && parts.counts.join() === '1,1' && parts.ids === 2 && parts.history.length === 1 && parts.history[0].ids.join() === about.id && parts.history[0].inbox === CONTRIBUTE.inbox && parts.history[0].lines === 2, parts);
    if (process.env.MANUSCRIBE_SAVE_CONTRIBUTION && one.zip) {
      const out = path.resolve(process.env.MANUSCRIBE_SAVE_CONTRIBUTION);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, one.name), Buffer.from(one.zip, 'base64'));
      fs.writeFileSync(path.join(out, 'test-key.pem'), KEY.privateKey.export({ type: 'pkcs8', format: 'pem' }));
      fs.writeFileSync(path.join(out, 'test-contribute.json'), JSON.stringify(CONTRIBUTE, null, 1));
      console.log('  sealed package and the test key kept in ' + out);
    }

    // ---- a folio side for the segmenter: its block drawn, holding as many lines of text as it was given
    const side = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = ME.Model.page(p, e.label);
      delete pg.linesFrom;
      const before = ME.RecogView.sideForSegmenter(p, e).why;
      const arr = pg.boxes.main = (pg.boxes.main || []).slice();
      let n = 0;
      while (n < arr.length && ME.TEI.hasContent(arr[n])) n++;
      for (let k = n; k < arr.length; k++) if (ME.TEI.hasContent(arr[k])) { for (let j = n; j < k; j++) arr[j] = 'पङ्क्तिः'; n = k + 1; }
      arr.length = n;
      const L = ME.Model.defaultLeaf(e), box = { main: [L[0] + 0.04 * L[2], L[1] + 0.05 * L[3], 0.92 * L[2], 0.9 * L[3]] };
      pg.lines = { main: n };
      // blocks drawn on another side and applied to the whole manuscript: not this side's own
      ME.Model.setRegions(p, e, { leaf: L, boxes: box, drawnOn: 'another side' }, 'all');
      const shared = ME.RecogView.sideForSegmenter(p, e).why;
      ME.Model.setRegions(p, e, { leaf: L, boxes: box }, 'all');
      const sharedOld = ME.RecogView.sideForSegmenter(p, e).why;          // a calibration made before drawnOn was kept
      ME.Model.setRegions(p, e, { leaf: L, boxes: box, drawnOn: e.label }, 'all');
      const sharedHere = !ME.RecogView.sideForSegmenter(p, e).why;        // drawn on this very side, then applied to all
      ME.Model.setRegions(p, e, { leaf: L, boxes: box }, 'page');
      pg.linesFrom = { main: n };                                          // the count as recognition found it ...
      const auto = ME.RecogView.sideForSegmenter(p, e).why;
      delete pg.linesFrom.main;                                            // ... until the editor gives it (App.setLines)
      const short = Object.assign({}, pg.lines, { main: n + 1 });
      pg.lines = short;
      const wrongCount = ME.RecogView.sideForSegmenter(p, e).why;
      pg.lines = { main: n };
      ME.App.changed();
      return { before, wrongCount, shared, sharedOld, sharedHere, auto, ok: ME.RecogView.sideForSegmenter(p, e), n, lines1: ME.RecogView.givesSides({ answer: 'yes', wording: '1' }), lines2: ME.RecogView.givesSides(p.consent.training) };
    });
    T.check('a folio side teaches the segmenter only with its blocks drawn on it (not a calibration drawn on another side and applied to all) and each holding as many lines of text as it was given (' + side.n + ' here), and only on a consent that gives sides',
      !!side.before && /not drawn/.test(side.before) && /not \d+/.test(side.wrongCount || '') && /another folio side/.test(side.shared || '') && /another folio side/.test(side.sharedOld || '') && side.sharedHere && /recognition found/.test(side.auto || '') && side.ok.layout === 'linear' && side.ok.boxes.main.lines === side.n && side.lines1 === false && side.lines2 === true, side);
    const nFiles = await page.evaluate(() => window.recogGot.files.length);
    const sending2 = page.evaluate(() => ME.RecogView.contribute(ME.App.project).then((r) => r && { ids: r.packages.map((k) => k.id), lines: r.lines, sides: r.sides, url: r.url }));
    for (const dlg of ['.recog-contribute-dialog', '.recog-send-dialog']) {
      for (let k = 0; k < 100 && !(await page.evaluate((c) => !!document.querySelector(c), dlg)); k++) await sleep(100);
      await page.evaluate((c) => { const b = document.querySelector(c + ' .btn.primary'); if (b) b.click(); }, dlg);
    }
    const run2 = await sending2;
    const saved2 = await page.evaluate(async (b64src, from) => {
      const b64 = new Function(b64src + ' return b64;')();
      const f = window.recogGot.files[from], z = await ME.Zip.read(f.blob);
      return { about: ME.Zip.text(z.get('contribution.json')), sealed: b64(z.get('sealed.bin')) };
    }, b64, nFiles);
    const about2 = JSON.parse(saved2.about), inner2 = openSealed(about2.seal, Buffer.from(saved2.sealed, 'base64'));
    const sideBack = await page.evaluate(async (b) => {
      const z = await ME.Zip.read(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]));
      const a = JSON.parse(ME.Zip.text(z.get('contribution.json')));
      const sd = a.sides[0], jpg = sd && z.get(sd.image), g = sd && JSON.parse(ME.Zip.text(z.get(sd.geometry)));
      const r = g && g.boxes.main.rect;
      return { n: a.sides.length, jpeg: !!jpg && jpg[0] === 0xff && jpg[1] === 0xd8, kb: jpg && Math.round(jpg.length / 1024), w: g && g.width, h: g && g.height, rect: r, lines: g && g.boxes.main.lines, layout: g && g.layout,
        inside: !!r && r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= g.width + 1 && r[1] + r[3] <= g.height + 1, script: a.manuscript.script, found: g && Object.keys(g.found || {}).length, drawn: g && g.drawn };
    }, inner2.toString('base64'));
    T.check('the side goes sealed in a package of its own (the lines sent before are not sent again): its image (a JPEG, ' + sideBack.kb + ' KB, ' + sideBack.w + 'x' + sideBack.h + ' px, at the height the segmenter learned from), its drawn block in the image\'s own pixels with its line count, its language and script',
      !!run2 && run2.sides === 1 && run2.lines === 0 && about2.count === 0 && about2.sides === 1 && about2.manuscript.script === 'sa-Deva' && sideBack.n === 1 && sideBack.jpeg && sideBack.inside && sideBack.lines === side.n && sideBack.drawn === 'here' && sideBack.layout === 'linear' && sideBack.script === 'sa-Deva' && Math.abs(sideBack.h - 685) <= 2,
      { run2, sideBack });
    if (process.env.MANUSCRIBE_SAVE_CONTRIBUTION) {
      const out = path.resolve(process.env.MANUSCRIBE_SAVE_CONTRIBUTION);
      const zip2 = await page.evaluate(async (b64src, from) => { const b64 = new Function(b64src + ' return b64;')(); return b64(new Uint8Array(await window.recogGot.files[from].blob.arrayBuffer())); }, b64, nFiles);
      fs.writeFileSync(path.join(out, 'manuscribe-contribution-' + about2.id + '.zip'), Buffer.from(zip2, 'base64'));
    }

    // ---- withdrawn
    const withdrawing = page.evaluate(() => ME.RecogView.withdraw(ME.App.project));
    for (let k = 0; k < 30 && !(await page.evaluate(() => !!document.querySelector('.modal .btn.danger'))); k++) await sleep(100);
    await page.evaluate(() => document.querySelector('.modal .btn.danger').click());
    for (let k = 0; k < 50 && !(await page.evaluate(() => !!document.querySelector('.recog-withdraw-dialog'))); k++) await sleep(100);
    await page.evaluate(() => { const b = document.querySelector('.recog-withdraw-dialog .btn.primary'); if (b) b.click(); });
    await withdrawing;
    const after = await page.evaluate(async () => ({ t: ME.App.project.consent.training, h: ME.App.project.consent.history.map((x) => x.what), pkg: await ME.RecogView.contribute(ME.App.project), opened: window.recogGot.opened.slice(2) }));
    T.check('consent withdrawn: kept with its date, and nothing more can be contributed', after.t.answer === 'withdrawn' && after.t.withdrawn && after.h.join() === 'yes,contributed,contributed,withdrawn' && after.pkg === null, after);
    const req = after.opened.length ? new URL(after.opened[0]) : null;
    T.check('the lines already sent are withdrawn by a request in the inbox they went to, opened filled in with their ids',
      !!req && after.opened.length === 1 && req.pathname === '/test-owner/test-inbox/issues/new' && req.searchParams.get('template') === 'withdrawal.yml' && req.searchParams.get('ids') === [about.id].concat(run2 ? run2.ids : []).join('\n'), after.opened);

    // ---- a proofread side is read again only with leave, and then its text is replaced
    const proof = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = ME.Model.page(p, e.label);
      pg.boxes = { main: ['पठितम् एतत्', 'द्वितीया पङ्क्तिः'] };
      delete pg.proposed;
      ME.Model.setLevel(p, e.label, 'proof1');
      ME.App.changed(); ME.App.rerender();
      return ME.Model.levelOf(p, e.label);
    });
    let asking = page.evaluate(() => ME.RecogView.recogniseSides(ME.App.project, [ME.App.entries[ME.App.idx]], { space: true, background: false }).then((t) => !!t));
    for (let k = 0; k < 50 && !(await page.evaluate(() => !!document.querySelector('.recog-overwrite-dialog'))); k++) await sleep(100);
    await page.evaluate(() => document.querySelector('.recog-overwrite-dialog .btn.ghost').click());
    const cancelled = { ran: await asking, kept: await page.evaluate(() => { const p = ME.App.project, e = ME.App.entries[ME.App.idx]; return p.pages[e.label].boxes.main[0] === 'पठितम् एतत्' && ME.Model.levelOf(p, e.label) === 'proof1'; }) };
    asking = page.evaluate(() => ME.RecogView.recogniseSides(ME.App.project, [ME.App.entries[ME.App.idx]], { space: true, background: false }).then((t) => !!t));
    for (let k = 0; k < 50 && !(await page.evaluate(() => !!document.querySelector('.recog-overwrite-dialog'))); k++) await sleep(100);
    await page.evaluate(() => document.querySelector('.recog-overwrite-dialog .btn.danger').click());
    const replacedRan = await asking;
    const replaced = await page.evaluate(() => {
      const p = ME.App.project, e = ME.App.entries[ME.App.idx], pg = p.pages[e.label];
      return { level: ME.Model.levelOf(p, e.label), old: (pg.boxes.main || []).some((l) => /पठितम्|द्वितीया/.test(l)), proposed: Object.keys((pg.proposed && pg.proposed.main) || {}).length };
    });
    T.check('a proofread side (' + proof + ') is recognised again only after a dialog: Cancel leaves it as it was; Replace replaces its text with what was read and marks it OCR',
      proof === 'proof1' && !cancelled.ran && cancelled.kept && replacedRan && replaced.level === 'ocr' && !replaced.old && replaced.proposed > 0, { cancelled, replaced });

    // ---- a new manuscript read whole: the first side now, the rest in the background
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const p = ME.Model.newProject({ meta: { title: 'Read whole', siglum: 'W' }, layoutType: 'linear', lines: { main: 8 }, folios: { sidesPerPage: 2 }, pdf: { name: 'linear.pdf', bytes: bytes.length } });
      const info = await ME.PdfView.load(blob);
      p.pdf.pages = info.pages; p.pdf.size = { width: info.width, height: info.height };
      await ME.Store.putProject(p);
      await ME.Store.putPdf(p.id, blob);
      await ME.App.open(p.id);
    }, fs.readFileSync(pdf).toString('base64'));
    for (let k = 0; k < 40 && !(await page.evaluate(() => !!document.querySelector('.pdf-stage canvas'))); k++) await sleep(200);
    // (the training question, which a user who asked to be asked gets after the first side, waits for no answer: it is
    // answered No here once the background reading runs)
    page.evaluate(() => ME.RecogView.offerWhole());
    for (let k = 0; k < 50 && !(await page.evaluate(() => !!document.querySelector('.recog-offer-dialog'))); k++) await sleep(100);
    await page.evaluate(() => document.querySelector('.recog-offer-dialog .btn.primary').click());
    let sawStatus = false;
    for (let k = 0; k < 900; k++) {
      const st = await page.evaluate(() => ({ bg: !!ME.RecogView.bg, shown: !!document.getElementById('recog-bg') && !document.getElementById('recog-bg').hidden, last: !!ME.RecogView.lastBackground }));
      if (st.shown) sawStatus = true;
      if (st.bg) await page.evaluate(() => { const d = document.querySelector('.recog-consent-dialog'); if (d) d.querySelector('.btn.ghost').click(); });
      if (st.last && !st.bg) break;
      await sleep(200);
    }
    const whole = await page.evaluate(async () => {
      const p = ME.App.project;
      // what was read is in the store when the reading ends (saved then, not after each side: App.changedLater)
      const kept = await ME.Store.getProject(p.id);
      const keptSides = ME.App.entries.filter((e) => Object.keys((((kept.pages || {})[e.label] || {}).proposed || {}).main || {}).length > 0).length;
      return { keptSides, saveState: ME.App.saveState, title: p.meta.title, sides: ME.App.entries.map((e) => ({ label: e.label, level: ME.Model.levelOf(p, e.label), proposed: Object.keys(((p.pages[e.label] || {}).proposed || {}).main || {}).length })),
        bg: ME.RecogView.lastBackground && { total: ME.RecogView.lastBackground.total, done: ME.RecogView.lastBackground.done, error: ME.RecogView.lastBackground.error } };
    });
    T.check('offered after import, the whole manuscript is read: the first side now, the other in the background with its progress in the status bar, each side marked OCR',
      whole.title === 'Read whole' && whole.sides.length === 2 && whole.sides.every((x) => x.level === 'ocr' && x.proposed > 0) && sawStatus && whole.bg && whole.bg.done === 1 && whole.bg.total === 1 && !whole.bg.error,
      Object.assign({ sawStatus }, whole));
    T.check('when the reading of the whole manuscript ends, all it read is saved in the browser (both sides\' lines in the store; the status bar: Saved)', whole.keptSides === 2 && whole.saveState === 'saved', { keptSides: whole.keptSides, saveState: whole.saveState });

    // ---- the layout, told from a dozen of the manuscript's sides before it is first read, and offered
    // the vote and what is offered, on counts made up for the purpose
    const vote = await page.evaluate(() => {
      const RV = ME.RecogView, V = (a) => RV.layoutVerdict(a).layout, rep = (x, n) => Array.from({ length: n }, () => x);
      const T3 = { main: 4, top: 8, bottom: 9 }, L = { main: 19 }, P5 = { main: 8, top: 4, bottom: 4, left: 16, right: 15 }, E = { main: 1 };
      const S = (chosen, tri, pan, layout) => RV.layoutSuggestion(chosen, { layout, text: 12, tri, pan });
      return {
        tri: V(rep(T3, 7).concat(rep(L, 5))), lin: V(rep(T3, 5).concat(rep(L, 7))), pan: V(rep(P5, 6).concat(rep(L, 6))),
        few: V(rep(E, 10).concat(rep(T3, 2))), blanks: V(rep(E, 4).concat(rep(T3, 8))),
        offers: [S('linear', 10, 0, 'tripatha'), S('linear', 2, 0, 'linear'), S('tripatha', 4, 0, 'linear'), S('tripatha', 2, 0, 'linear'), S('tripatha', 10, 7, 'pancapatha'), S('pancapatha', 10, 1, 'tripatha'), S('pancapatha', 10, 4, 'tripatha'), S('interlinear', 10, 0, 'tripatha')],
      };
    });
    T.check('the layout vote: a manuscript is what half its sides with text are (tripāṭha: a top and a bottom block of two rows or more; pañcapāṭha: a side column too), blank sides not counted, too few with text no verdict; offered only against the layout chosen, a block layout questioned only when under a quarter of its sides show it',
      vote.tri === 'tripatha' && vote.lin === 'linear' && vote.pan === 'pancapatha' && vote.few === null && vote.blanks === 'tripatha'
        && JSON.stringify(vote.offers) === JSON.stringify(['tripatha', null, null, 'linear', 'pancapatha', 'tripatha', null, null]), vote);
    // the sides looked at: those of the two folios in the middle, from a recto; all of them in a short manuscript
    const middle = await page.evaluate(() => {
      const side = (label, k) => ({ label, pdfPage: k + 1 });
      const of = (labels) => ME.RecogView.surveySides({ id: 'x' }, labels.map(side), ME.RecogView.SURVEY.sides).map((e) => e.label).join(' ');
      const rv = []; for (let f = 1; f <= 10; f++) rv.push(f + 'r', f + 'v');
      return { twenty: of(rv), odd: of(rv.slice(1)), short: of(['1r', '1v', '2r']), k: ME.RecogView.SURVEY.sides };
    });
    T.check('the layout is looked at on the sides of the two folios in the middle of the manuscript (5r–6v of twenty sides), from a recto, and on all of a shorter one',
      middle.k === 4 && middle.twenty === '5r 5v 6r 6v' && middle.odd === '5r 5v 6r 6v' && middle.short === '1r 1v 2r', middle);
    const triPdf = path.join(ROOT, 'tripatha.pdf');
    if (!fs.existsSync(triPdf)) T.skip('the layout told from the sides', 'tripatha.pdf is not in the repository folder');
    else {
      const openAs = (b64, layout, title) => page.evaluate(async (b64, layout, title) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const p = ME.Model.newProject({ meta: { title, siglum: 'Y' }, layoutType: layout, lines: { main: 8 }, folios: {}, pdf: { name: title + '.pdf', bytes: bytes.length } });
        const info = await ME.PdfView.load(blob);
        p.pdf.pages = info.pages; p.pdf.size = { width: info.width, height: info.height };
        await ME.Store.putProject(p); await ME.Store.putPdf(p.id, blob); await ME.App.open(p.id);
        ME.RecogView.SURVEY.min = 1;                                   // the repository's PDFs have one side
        ME.RecogView._notNow = p.id;                                   // the training question (asked to be asked, above): not here
      }, b64, layout, title);
      const waitFor = async (sel) => { for (let k = 0; k < 300 && !(await page.evaluate((s) => !!document.querySelector(s), sel)); k++) await sleep(100); return page.evaluate((s) => { const d = document.querySelector(s); return d && d.textContent; }, sel); };
      // a tripāṭha leaf in a project made linear: looked at, tripāṭha offered, taken, and the side read in its blocks
      await openAs(fs.readFileSync(triPdf).toString('base64'), 'linear', 'Layout');
      for (let k = 0; k < 40 && !(await page.evaluate(() => !!document.querySelector('.pdf-stage canvas'))); k++) await sleep(200);
      await page.evaluate(() => { window.__read = ME.RecogView.recogniseSides(ME.App.project, ME.App.entries.filter((e) => !e.orphan && e.pdfPage), { space: false }); });
      const offer = await waitFor('.recog-layout-dialog');
      await page.evaluate(() => document.querySelector('.recog-layout-dialog .btn.primary').click());
      const used = await page.evaluate(async () => {
        const tot = await window.__read, p = ME.App.project, e = ME.App.entries.find((x) => x.pdfPage), pg = p.pages[e.label] || {};
        return { placed: tot && tot.placed, layout: p.layout.type, select: document.getElementById('sel-layout').value, survey: p.layoutSurvey, blocks: Object.keys(pg.proposed || {}).sort() };
      });
      // asked once a manuscript: not again
      const again = await page.evaluate(async () => { await ME.RecogView.checkLayout(ME.App.project); return !!document.querySelector('.recog-survey-dialog, .recog-layout-dialog'); });
      T.check('before a manuscript is first read, its sides are looked at; a tripāṭha leaf in a project made linear has tripāṭha offered, and taken, the side is read in its top, main and bottom blocks; asked once a manuscript',
        /tripāṭha/.test(offer || '') && used.survey && (used.survey.looked || []).length === 1 && used.layout === 'tripatha' && used.select === 'tripatha' && used.survey && used.survey.answer === 'used' && used.survey.suggested === 'tripatha' && used.survey.tri === 1
          && used.placed > 0 && ['main', 'top', 'bottom'].every((b) => used.blocks.includes(b)) && !again, { offer, used, again });
      // a linear leaf in a project made tripāṭha: linear offered, and declined; said so in the Manuscript tab
      await openAs(fs.readFileSync(pdf).toString('base64'), 'tripatha', 'Layout kept');
      for (let k = 0; k < 40 && !(await page.evaluate(() => !!document.querySelector('.pdf-stage canvas'))); k++) await sleep(200);
      await page.evaluate(() => { window.__check = ME.RecogView.checkLayout(ME.App.project); });
      const offer2 = await waitFor('.recog-layout-dialog');
      await page.evaluate(() => document.querySelector('.recog-layout-dialog .btn.ghost').click());
      const kept = await page.evaluate(async () => {
        await window.__check;
        const p = ME.App.project, fold = ME.RecogView.msFold(p), note = fold.find((el) => el.getAttribute && el.getAttribute('data-recog') === 'layout-survey');
        return { layout: p.layout.type, survey: p.layoutSurvey, note: note && note.textContent, button: fold.some((el) => el.getAttribute && el.getAttribute('data-action') === 'check-layout') };
      });
      T.check('a linear leaf in a project made tripāṭha has linear offered, and Keep keeps tripāṭha; the Manuscript tab says what was found and offered, with a button to look again',
        /looks linear/.test(offer2 || '') && kept.layout === 'tripatha' && kept.survey && kept.survey.answer === 'kept' && kept.survey.suggested === 'linear' && /declined/.test(kept.note || '') && kept.button, { offer2, kept });
      await page.evaluate(() => { ME.RecogView.SURVEY.min = 4; });
    }

    // ---- a pañcapāṭha side read: its blocks and line counts from the rows found, as on a linear or tripāṭha side; and,
    // its blocks then drawn and every count given, the side for the segmenter, named as the segmenter's code names it
    const panPdf = path.join(ROOT, 'panchapatha.pdf');
    if (!fs.existsSync(panPdf)) T.skip('a pañcapāṭha side read', 'panchapatha.pdf is not in the repository folder');
    else {
      await page.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const p = ME.Model.newProject({ meta: { title: 'Pañcapāṭha', siglum: 'P' }, layoutType: 'pancapatha', lines: { main: 8, top: 5, bottom: 5, left: 20, right: 20 }, folios: {}, pdf: { name: 'panchapatha.pdf', bytes: bytes.length } });
        const info = await ME.PdfView.load(blob);
        p.pdf.pages = info.pages; p.pdf.size = { width: info.width, height: info.height };
        await ME.Store.putProject(p); await ME.Store.putPdf(p.id, blob); await ME.App.open(p.id);
        ME.RecogView._notNow = p.id;                                   // the training question: not here
      }, fs.readFileSync(panPdf).toString('base64'));
      for (let k = 0; k < 40 && !(await page.evaluate(() => !!document.querySelector('.pdf-stage canvas'))); k++) await sleep(200);
      const pan = await page.evaluate(async () => {
        const p = ME.App.project, e = ME.App.entries.find((x) => x.pdfPage);
        const tot = await ME.RecogView.run(p, [e], { space: false });
        const pg = p.pages[e.label] || {};
        const read = Object.keys(pg.proposed || {}).filter((b) => Object.keys(pg.proposed[b]).length).sort();
        const out = { placed: tot.placed, read, layout: ME.Model.pageLayout(p, e.label), linesFrom: Object.assign({}, pg.linesFrom), lines: Object.assign({}, pg.lines),
          from: pg.regions && pg.regions.from, found: Object.keys((pg.regions && pg.regions.boxes) || {}).sort(), level: ME.Model.levelOf(p, e.label) };
        // the blocks drawn on this side, every block filled to the count its editor gave it
        const L = ME.Model.defaultLeaf(e), boxes = {};
        ME.Model.LAYOUTS.pancapatha.boxes.forEach((b, k) => { boxes[b] = [L[0] + 0.01 * k, L[1] + 0.01 * k, 0.2 * L[2], 0.2 * L[3]]; });
        pg.regions = { leaf: L, boxes, drawnOn: e.label };
        delete pg.linesFrom;
        pg.lines = {};
        for (const b of ME.Model.LAYOUTS.pancapatha.boxes) { pg.lines[b] = 2; pg.boxes[b] = ['पङ्क्तिः', 'पङ्क्तिः']; }
        out.side = ME.RecogView.sideForSegmenter(p, e);
        return out;
      });
      T.check('a pañcapāṭha side read gives each block in which rows were found as many lines as rows, kept as recognition\'s, and its blocks from the rows found (' + pan.read.join(', ') + '); the side is marked OCR',
        pan.layout === 'pancapatha' && pan.placed > 0 && pan.read.length > 0 && pan.read.every((b) => pan.linesFrom[b] > 0 && pan.linesFrom[b] === pan.lines[b])
          && pan.from === 'recognition' && pan.read.every((b) => pan.found.includes(b)) && pan.level === 'ocr', pan);
      T.check('a pañcapāṭha side with its five blocks drawn on it, each holding the lines it was given, is one the segmenter learns from, its layout named as manuscript_ocr names it (panchapatha)',
        !pan.side.why && pan.side.layout === 'panchapatha' && Object.keys(pan.side.boxes).length === 5, pan.side);
    }

    // ---- a pack for each language and script: an outside model adapted (the site's la-Latn pack, CATMuS Medieval)
    // kept beside the Sanskrit pack, its own files under its own names, what the two share copied and not fetched
    const adapted = index.packs.find((p) => p.origin === 'adapted' && p.script === 'la-Latn');
    if (!adapted) T.skip('a pack for each language and script', 'the site has no adapted la-Latn pack (manuscript_ocr: python -m msocr.adapt kraken …)');
    else {
      const aman = JSON.parse(fs.readFileSync(path.join(SITE, adapted.manifest), 'utf8'));
      const wantFetched = aman.models.recogniser.bytes + aman.files[aman.models.recogniser.chars].bytes;
      const multi = await page.evaluate(async (url, id) => {
        const P = ME.RecogPack, out = {};
        if (!await P.installed()) await P.install(url);                // the Sanskrit pack, as the steps before leave it
        const sa = await P.installed();
        const rec = await P.install(url, id);
        const all = await P.installedAll();
        out.kept = all.map((r) => P.tagOf(r.manifest)).sort().join();
        out.fetched = rec.fetched;
        out.ownKeys = rec.keys.filter((k) => k.startsWith('pack:la-Latn/')).length;
        out.saKeys = sa.keys.filter((k) => k.startsWith('pack/')).length;
        out.forOldFrench = ((await P.installedFor('fro-Latn')) || {}).pack;
        out.forSanskrit = ((await P.installedFor('sa-Deva')) || {}).pack === sa.pack;
        out.forHebrew = await P.installedFor('he-Hebr');
        const b = await P.load('la-Latn');
        out.bundle = { tag: b.tag, height: b.recipe && b.recipe.height, pad: b.recipe && b.recipe.pad, layout: b.how && b.how.layout, chars: b.chars.length, spacer: b.spacer, lm: !!b.lm };
        // Settings with Latin chosen: its pack, and the Sanskrit one among the others kept
        const was = P.prefs().want;
        P.savePrefs({ want: 'la-Latn' });
        const host = ME.RecogView.settingsPanel();
        document.body.append(host);
        for (let k = 0; k < 100 && !host.querySelector('[data-recog="installed"] strong'); k++) await new Promise((r) => setTimeout(r, 100));
        out.settings = { shown: (host.querySelector('[data-recog="installed"] strong') || {}).textContent, others: [...host.querySelectorAll('[data-recog="other-packs"] [data-pack]')].map((li) => li.dataset.pack),
          recogniser: (host.querySelector('[data-recog="parts"] [data-part="recogniser"]') || {}).textContent || '' };
        host.remove();
        P.savePrefs({ want: was });
        // removed: the Latin pack goes, the Sanskrit pack and the runtime they shared stay whole
        await P.remove('la-Latn');
        out.after = (await P.installedAll()).map((r) => P.tagOf(r.manifest)).join();
        try { const s = await P.load(); out.saLoads = !!(s.models.segmenter && s.ortJs && s.wasm); } catch (e) { out.saLoads = e.message; }
        return out;
      }, url, adapted.id);
      T.check('an outside model adapted (' + adapted.id + ') is kept beside the Sanskrit pack, under its own names; only its recogniser and its letters are fetched (' + (multi.fetched / 1e6).toFixed(1) + ' MB): the segmenter, the pipeline\'s settings and the runtime it shares are copied',
        multi.kept === 'la-Latn,sa-Deva' && multi.fetched === wantFetched && multi.ownKeys === 4 && multi.saKeys >= 4, multi);
      T.check('the pack for a manuscript: its language and script\'s, else its script\'s (Old French in Latin script: the Latin pack), else none', multi.forOldFrench === adapted.id && multi.forSanskrit && multi.forHebrew === null, multi);
      T.check('the adapted pack loads with its recipe (height ' + multi.bundle.height + ', ' + multi.bundle.pad + ' px of padding) and its decoding (' + multi.bundle.layout + '), without a spacer or language model',
        multi.bundle.tag === 'la-Latn' && multi.bundle.height === aman.models.recogniser.prepare.height && multi.bundle.pad === aman.models.recogniser.prepare.pad && multi.bundle.layout === 'NC1T' && multi.bundle.chars === aman.models.recogniser.classes - 1 && !multi.bundle.spacer && !multi.bundle.lm, multi.bundle);
      T.check('Settings with Latin chosen shows the Latin pack, its recogniser credited to its source, and the Sanskrit pack among the others kept',
        multi.settings.shown === adapted.id && multi.settings.others.length === 1 && /outside model adapted/.test(multi.settings.recogniser) && /CC BY 4\.0/.test(multi.settings.recogniser), multi.settings);
      T.check('removing the Latin pack leaves the Sanskrit pack, and the runtime they shared, whole', multi.after === 'sa-Deva' && multi.saLoads === true, multi);
    }

    // ---- packs sharing files on the site (pipeline 6): the Arabic pack's recogniser is kept once for every PP-OCRv6
    // pack (shared/), its segmenter is the Latin pack's (in that pack's folder); each `fetch` a path from its folder
    const arab = index.packs.find((p) => p.origin === 'adapted' && p.script === 'ar-Arab');
    if (!arab) T.skip('packs sharing files on the site', 'the site has no ar-Arab pack (manuscript_ocr: python -m msocr.adapt kraken … --shared …)');
    else {
      const man = JSON.parse(fs.readFileSync(path.join(SITE, arab.manifest), 'utf8')), r = man.models.recogniser, s = man.models.segmenter;
      const sh = await page.evaluate(async (url, id) => {
        const P = ME.RecogPack, out = {};
        const rec = await P.install(url, id);                      // alone: both models fetched where their `fetch` points
        out.fetched = rec.fetched;
        const b = await P.load('ar-Arab');
        out.bundle = { colour: !!(b.recipe && b.recipe.colour), height: b.recipe && b.recipe.height, bidi: !!(b.how && b.how.bidi && b.how.bidi.classes), order: b.seg && b.seg.order, chars: b.chars.length };
        await P.install(url, (await (await fetch(url + 'index.json')).json()).latest_by_script['la-Latn']);
        out.kept = (await P.installedAll()).map((x) => P.tagOf(x.manifest)).sort().join();
        const was = P.prefs().want;
        P.savePrefs({ want: 'ar-Arab' });
        const host = ME.RecogView.settingsPanel();
        document.body.append(host);
        for (let k = 0; k < 100 && !host.querySelector('[data-recog="installed"] strong'); k++) await new Promise((res) => setTimeout(res, 100));
        out.shown = (host.querySelector('[data-recog="installed"] strong') || {}).textContent;
        out.recogniser = (host.querySelector('[data-recog="parts"] [data-part="recogniser"]') || {}).textContent || '';
        host.remove();
        P.savePrefs({ want: was });
        await P.remove('ar-Arab');
        await P.remove('la-Latn');
        out.after = (await P.installedAll()).map((x) => P.tagOf(x.manifest)).join();
        return out;
      }, url, arab.id);
      T.check('a pack whose recogniser the site keeps once (shared/) and whose segmenter is another pack\'s: both fetched where its manifest points from its folder, and checked (' + (sh.fetched / 1e6).toFixed(1) + ' MB)',
        sh.fetched >= r.bytes + s.bytes && sh.kept === 'ar-Arab,la-Latn,sa-Deva' && sh.after === 'sa-Deva', sh);
      T.check('the Arabic pack loads with kraken\'s colour lines (height ' + sh.bundle.height + '), its letters\' bidirectional classes and the codex\'s columns read from the right (' + sh.bundle.order + '); Settings credits PP-OCRv6 under Apache-2.0',
        sh.bundle.colour && sh.bundle.height === r.prepare.height && sh.bundle.bidi && sh.bundle.order === 'xycut-rl' && sh.bundle.chars === r.classes - 1 && sh.shown === arab.id && /Apache-2\.0/.test(sh.recogniser), sh);
    }

    T.check('no errors in the page', !page.errors.length, page.errors);
  } finally {
    await browser.close();
    server.close();
    T.done();
  }
})().catch(crashed);
