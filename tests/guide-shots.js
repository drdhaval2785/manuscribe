// The pictures of the short guide (App.showGuide), taken from the app as one uses it: a manuscript brought in, its
// first folio side read by recognition and corrected, the scribe's deletion, addition and a note tagged, the
// transcription exported as TEI XML; a second, slightly different transcription of the same side; the two collated
// into an edition, and the edition exported as PDF. Each picture is cut from the window and written as WebP into
// app/img/guide/ (run `node tools/precache.mjs` afterwards). Not a test, and run.js does not run it.
//
//   node tests/guide-shots.js          (MANUSCRIBE_GUIDE_RAW: where the uncut pictures go, a folder of the system's own)
//
// The manuscript is the owner's: LDII 82320 (Lalbhai Dalpatbhai Institute of Indology, Ahmedabad), MANUSCRIBE_GUIDE_PDF
// or ../../lexicon_manuscripts/abhidhanachintamani_commentaries/bhanuchandra/manuscripts/LDII_82320.pdf; the recognition
// pack comes from the site's folder (MANUSCRIBE_RECOG_SITE, or ../../lexicon_manuscripts/manuscribe-models), served
// here. Without either it says so and stops.
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const { launch, sleep, ROOT } = require('./h');

const PDF = process.env.MANUSCRIBE_GUIDE_PDF || path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'abhidhanachintamani_commentaries', 'bhanuchandra', 'manuscripts', 'LDII_82320.pdf');
const SITE = process.env.MANUSCRIBE_RECOG_SITE || path.resolve(ROOT, '..', '..', 'lexicon_manuscripts', 'manuscribe-models');
const OUT = path.join(ROOT, 'app', 'img', 'guide');
// the width of each picture, in pixels: shown at about 700 CSS px in the guide, so a little sharper than one to one
const WIDTH = 1100;
const RAW = process.env.MANUSCRIBE_GUIDE_RAW || path.join(os.tmpdir(), 'manuscribe-guide');

// Folio 1r as recognition read it and as it was then corrected against the scan: the misread letters put right, the
// spaces put in after anusvāras taken out, words parted; the two opening verses (c0-1, c0-2) and the comments on
// Abhidhānacintāmaṇi 1.1 and 1.2 (c1.1-1, c1.2-1) marked as citation blocks, their IDs given by hand; the comment
// on 1.3, which runs on to 1v, left outside a block. To show the scribe's tags, रूढि is put in before रूढयौगिक to be
// struck out, and इंद्रः is marked as added above the line: neither is so in the manuscript. मंडप is marked unclear,
// and the note on the title is the editor's.
const TITLE = 'Viviktanāmasaṃgraha of Bhānucandra';
// witness B: the same side as another transcriber gave it, with a few readings of its own (and none of A's tags)
const B_READINGS = [
  ['सर्वशब्दार्थसद्रत्नसंपदां', 'सर्वशब्दार्थरत्नसंपदां'],
  ['नाम च नाम्नी च नामानि च नामानि', 'नाम च नामानि च नामानि'],
  ['कविपरंपरायातत्वात्', 'कविपरंपरागतत्वात्'],
  ['अर्हतस्तीर्थकरान्', 'अर्हतस्तीर्थंकरान्'],
  ['धातुपारायणादिभिरंगैः', 'धातुपाठादिभिरंगैः'],
  ['कविजनप्रसिद्धा उच्यंते', 'कविजनप्रसिद्धाः कथ्यंते'],
  ['गुणश्च नीलपीतादिः', 'गुणो नीलपीतादिः'],
  ['स योग इति तट्टीका २', 'स योग इति २'],
];
const A_LINES = [
  '॥ऐ०॥ श्रीसर्वज्ञाय नमः <x-marker type="lg-start" id="c0-1"/>सर्वशब्दार्थसद्रत्नसंपदां रोहणावनीं <x-marker type="l"/>नत्वा सर्वविदां वाचं सर्वभाषानुगामिनीं १<x-marker type="lg-end"/> <x-marker type="lg-start" id="c0-2"/>श्रीहेमकोशे कुर्वेहं ',
  'शेषसंग्रहसंयुतं <x-marker type="l"/>किंचिल्लिंगादि निर्णीय विविक्तं नामसंग्रहं २<x-marker type="lg-end"/> <x-marker type="p-start" id="c1.1-1"/>अर्हं तत्रायमादिमः श्लोकः प्रणिपत्येति १ व्याख्या अर्हं ।',
  'श्रीहेमचंद्राचार्यः नाम्नां मालां तनोमीति क्रियासंबंधः । नाम च नाम्नी च नामानि च नामानि स्यादावसंख्येय इत्येकशेषः तेषां ना',
  'म्नां कथंभूतानां नाम्नां रूढानि कविपरंपरायातत्वात्प्रसिद्धानि यौगिकानि च गुणक्रियास्वस्वामित्वादिसंबंधलक्षणयोगजाता',
  'नि मिश्राणि च रूढियोगवंतीति द्वंद्वे रूढिरूढयौगिकमिश्राणि तेषां किं कृत्वा अर्हतस्तीर्थकरान् प्रणिपत्य किंभूतोहं सिद्धं प्रतिष्ठां',
  'प्राप्तं सांगं लिंगानुशासनधातुपारायणादिभिरंगैः सहितं । शब्दानुशासनं श्रीसिद्धहेमचंद्राभिधानं व्याकरणं यस्य स । सि',
  'द्धसांगशब्दानुशासनः १<x-marker type="p-end"/> <x-marker type="p-start" id="c1.2-1"/>अथ रूढशब्दान् व्याख्याति व्युत्पत्तिरहिता इति २ व्युत्पत्त्या धातुप्रत्ययविभागेन रहि',
  'ती अन्वर्थवर्जिताः शब्दा । नामानि रूढाः कविजनप्रसिद्धा उच्यंते इति शेषः ते के इत्याह आखंडलादयः आखंडल आदि',
  'र्येषां ते तथा आखंडल इंद्रः आदिशब्दान्मंडप इत्यादयः योगलक्षणमाह शब्दानां परस्परं अर्थानुगमनं अन्वयः स योग उच्य',
  'ते युज्यते गुणक्रियासंबंधैरिति व्युत्पत्तेः तुरव्ययं विशेषे सयोगः गुणक्रियासंबंधसंभवः गुणश्च नीलपीतादिः क्रिया च करोत्या',
  'दिका संबंधश्च वक्ष्यमाणः स्वस्वामित्वादिरिति द्वंद्वे गुणक्रियासंबंधास्तेभ्यः संभव उत्पत्तिर्यस्य स तथा यदुक्तं योगो गुणेन क्रिय',
  'या संबंधेन वा कृतोन्वय इति शब्दानां परस्परमर्थानुगमनं अन्वयः स योग इति तट्टीका २<x-marker type="p-end"/> गुणकृतयोगेन योगिकानुदाहरति गु',
  'णत इति गुणतो नीलपीतादिगुणनिबंधनो येषां योगस्ते शब्दा नीलकंठाद्याः नीलः कंठोस्येति गुणप्राधान्यान्नीलकंठः शंभुस',
];

function siteServer() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    const f = path.join(SITE, rel);
    if (!f.startsWith(SITE) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404, { 'access-control-allow-origin': '*' }); res.end(); return; }
    res.writeHead(200, { 'content-type': rel.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'access-control-allow-origin': '*' });
    res.end(fs.readFileSync(f));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

(async () => {
  for (const [what, f] of [['the manuscript', PDF], ['the recognition site', path.join(SITE, 'index.json')]]) if (!fs.existsSync(f)) { console.log('No ' + what + ' at ' + f); process.exit(1); }
  fs.mkdirSync(RAW, { recursive: true });
  const say = (m) => console.log(new Date().toTimeString().slice(0, 8) + '  ' + m);
  const server = await siteServer();
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const { browser, page } = await launch('guide', { fonts: true });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  const raw = async (name, el) => {
    const file = path.join(RAW, name + '.png');
    // a part of the window as a clip of it: an element's own screenshot may lay the page out at another size for a
    // moment, which the app answers by drawing the folio again (narrow.js), losing a tag being inserted
    const clip = !el ? null : el.width ? el : await page.evaluate((sels) => {
      const rs = [].concat(sels).map((sel) => { const all = document.querySelectorAll(sel); return all[all.length - 1].getBoundingClientRect(); });
      const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
      return { x, y, width: Math.max(...rs.map((r) => r.right)) - x, height: Math.max(...rs.map((r) => r.bottom)) - y };
    }, el);
    await page.screenshot(Object.assign({ path: file, captureBeyondViewport: false }, clip ? { clip } : {}));
    say('picture ' + name);
  };
  // a button of the dialog on top, by its words
  const button = (words) => page.evaluate((words) => {
    const dialogs = document.querySelectorAll('.modal-backdrop'), top = dialogs[dialogs.length - 1];
    const b = top && [...top.querySelectorAll('button')].find((x) => x.textContent.trim() === words);
    if (b) b.click();
    return !!b;
  }, words);
  // no toast in the picture
  const quiet = async () => { await page.evaluate(() => document.querySelectorAll('#toasts .toast').forEach((t) => t.remove())); await sleep(200); };
  const waitFor = async (fn, arg, ms = 30000) => { for (let t = 0; t < ms; t += 200) { if (await page.evaluate(fn, arg)) return true; await sleep(200); } return false; };
  const dialog = (title) => waitFor((title) => [...document.querySelectorAll('.modal-backdrop .modal-title, .modal-backdrop h2')].some((h) => h.textContent.trim() === title), title);

  // ---- the recognition pack, from the site
  say('installing the Sanskrit pack from ' + SITE);
  const pack = await page.evaluate(async (url) => {
    ME.RecogPack.setSource(url);
    const idx = await ME.RecogPack.catalogue(url);
    const id = (idx.latest_by_script && idx.latest_by_script['sa-Deva']) || idx.latest;
    const rec = await ME.RecogPack.install(url, id, () => {}, ['lm', 'spacer']);
    return rec.pack;
  }, url);
  say('installed ' + pack);

  // ---- 1 · the manuscript brought in
  await page.evaluate(() => document.querySelector('[data-action="new-transcription"]').click());
  await dialog('New transcription');
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.evaluate(() => [...document.querySelectorAll('.modal .btn')].find((b) => b.textContent === 'Choose manuscript PDF…').click())]);
  await chooser.accept([PDF]);
  await sleep(500);
  await page.evaluate((TITLE) => {
    const m = document.querySelector('.modal .new-project');
    const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const inputs = m.querySelectorAll('section');
    set(inputs[1].querySelector('input[placeholder^="e.g. Haim"]'), TITLE);
    set(inputs[1].querySelector('input[placeholder="e.g. P1"]'), 'A');
    const nums = inputs[2].querySelectorAll('input[type="number"]');
    set(nums[0], '13');
    set(nums[nums.length - 1], '100');
    const fol = inputs[3].querySelectorAll('input[type="number"]');
    set(fol[0], '2');
    set(fol[1], '1');
  }, TITLE);
  await sleep(300);
  await page.setViewport({ width: 1440, height: 2400, deviceScaleFactor: 2 });
  await sleep(700);
  const newParts = await page.evaluate(() => {
    const m = document.querySelector('.modal'), sec = m.querySelectorAll('.new-project section'), R = (e) => e.getBoundingClientRect();
    const band = (top, bottom) => ({ x: R(m).left, y: top, width: R(m).width, height: bottom - top });
    const cards = [...sec[2].querySelectorAll('.layout-card')], row = cards.filter((c) => Math.abs(R(c).top - R(cards[0]).top) < 4);
    return [band(R(m).top, R(sec[1]).bottom + 8), band(R(sec[2]).top - 8, Math.max(...row.map((c) => R(c).bottom)) + 4),
      band(R(sec[2].querySelector('.opt-title')).top - 8, R(sec[3]).bottom + 8)];
  });
  for (const [k, r] of newParts.entries()) await raw('1-new-' + k, r);
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await sleep(500);
  await button('Create');
  await dialog('Read this manuscript?');
  await sleep(800);
  await raw('2-offer', '.modal');
  await button('Not now');
  await sleep(1500);
  await raw('2-opened');

  // ---- 2 · folio 1r read by recognition
  await page.evaluate(() => document.querySelector('[data-action="recognise-toolbar"]').click());
  for (let k = 0; k < 300; k++) {
    if (await page.evaluate(() => !!document.querySelector('.modal [data-recog="count"]'))) break;
    // the layout looked at before a manuscript is first read (its own progress dialog), and, where it looks otherwise
    // than chosen, the question: linear is kept
    if (await page.evaluate(() => !!document.querySelector('.recog-layout-dialog'))) {
      await raw('2-layout', '.modal');
      await page.evaluate(() => [...document.querySelectorAll('.recog-layout-dialog button')].find((b) => /^Keep /.test(b.textContent)).click());
    }
    await sleep(200);
  }
  await page.evaluate(() => { const b = document.querySelector('.modal [data-recog="background"]'); if (b) b.checked = false; });
  await raw('2-recognise', '.modal');
  await button('Recognise');
  const wasRead = await waitFor(() => { const ls = [...document.querySelectorAll('.folio .line')]; return ls.filter((l) => l.textContent.trim()).length >= 10; }, null, 120000);
  await sleep(1500);
  say('read: ' + wasRead);
  await quiet();
  await raw('2-read', ['#topbar .proj-title', '#workspace']);
  const read = await page.evaluate(() => { const e = ME.App.entries[ME.App.idx]; return ME.App.project.pages[e.label].boxes.main.slice(); });
  fs.writeFileSync(path.join(RAW, 'read.json'), JSON.stringify(read, null, 1));

  // ---- 3 · the lines corrected against the scan, and accepted
  const setLines = (from, to) => page.evaluate((lines, from, to) => {
    const A = ME.App, pg = A.project.pages[A.entries[A.idx].label];
    for (let i = from; i < to; i++) pg.boxes.main[i] = lines[i];
    A.rerender(); A.changed();
  }, A_LINES, from, to);
  const accept = (from, to) => page.evaluate(async (from, to) => {
    for (let i = from; i < to; i++) { ME.Editor.focusLine('main', i, 0); ME.App.acceptProposed(false); }
  }, from, to);
  await setLines(0, 7);
  await accept(0, 7);
  await page.evaluate(() => ME.Editor.focusLine('main', 6, 20));
  await sleep(1200);
  await quiet();
  // (the typing area and the status bar: the scan is in the picture before)
  await raw('3-corrected', ['#midbar', '#editor-pane', '#statusbar']);
  await setLines(7, 13);
  await accept(7, 13);
  // and the side marked as read against the scan (the status bar's level)
  await page.evaluate(() => { const s = document.getElementById('sel-proof'); s.value = 'proof1'; s.dispatchEvent(new Event('change', { bubbles: true })); });
  await quiet();

  // ---- 4 · the scribe's deletion and addition, an unclear reading, a note: each selected and tagged by its key
  const select = (i, text, collapseAtEnd) => page.evaluate((i, text, end) => {
    const line = ME.Editor.lineEl('main', i);
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const k = n.data.indexOf(text);
      if (k < 0) continue;
      line.focus();
      const r = document.createRange();
      r.setStart(n, end ? k + text.length : k); r.setEnd(n, k + text.length);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      return true;
    }
    return false;
  }, i, text, !!collapseAtEnd);
  const key = async (code) => { await page.keyboard.down('Control'); await page.keyboard.down('Alt'); await page.keyboard.press(code); await page.keyboard.up('Alt'); await page.keyboard.up('Control'); await sleep(500); };
  const tagged = {};
  tagged.del = await select(4, 'रूढिरूढ') && await page.evaluate(() => { const s = getSelection(), r = s.getRangeAt(0); r.setEnd(r.startContainer, r.startOffset + 4); s.removeAllRanges(); s.addRange(r); return true; });
  await key('KeyD');
  tagged.add = await select(8, 'इंद्रः');
  await key('KeyA');
  await raw('4-add', '.modal');
  await button('Insert');
  await sleep(400);
  tagged.unclear = await select(8, 'मंडप');
  await key('KeyU');
  tagged.note = await select(1, 'नामसंग्रहं', true);
  await key('KeyN');
  // (its text field is the one focused; typed as a person would, not set, so that the field's own handling sees it)
  await waitFor(() => { const a = document.activeElement; return !!(a && a.closest('.modal') && /^(TEXTAREA|INPUT)$/.test(a.tagName)); });
  await page.keyboard.type('The title of the work: Viviktanāmasaṃgraha, as the cover of the manuscript has it.');
  // an editor's note, in English, printed below the folio: not one the scribe wrote in a margin
  await page.evaluate(() => {
    const field = (words) => [...document.querySelectorAll('.modal label.field, .modal .field')].find((f) => (f.querySelector('span') || {}).textContent === words);
    const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    set(field('Place').querySelector('select'), '');
    set(field('Language').querySelector('select'), 'en');
    set(field('Responsibility (editorial: shown below the folio)').querySelector('input'), 'editorial');
  });
  await raw('4-note', '.modal');
  await button('Insert');
  await sleep(600);
  // the note's mark clicked, so that the Tag panel shows it; the picture is made of three parts of the window: the bar
  // of tags and the lines above it, and the panel beside them (tagsParts, in CSS pixels)
  const note = await page.evaluate(() => { const r = ME.Editor.lineEl('main', 1).querySelector('.t-note').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(note.x, note.y);
  await sleep(900);
  await quiet();
  const tagsParts = await page.evaluate(() => {
    const R = (e) => e.getBoundingClientRect();
    const lines = [...Array(9).keys()].map((i) => R(ME.Editor.lineEl('main', i))), folio = R(document.querySelector('.folio'));
    const top = Math.min(...lines.map((r) => r.top)) - 22, bottom = Math.max(...lines.map((r) => r.bottom)) + 8;
    const sb = document.getElementById('sidebar'), pre = [...sb.querySelectorAll('pre')].filter((e) => R(e).height > 0).pop();
    // the lines from their numbers to a little past the last tag; the bar of tags to its last editorial one (gap)
    const tagged = ['.t-del', '.t-add', '.t-unclear', '.t-note'].map((sel) => document.querySelector('.folio ' + sel)).filter(Boolean).map(R);
    const left = Math.max(folio.left, Math.min(...lines.map((r) => r.left)) - 34), right = Math.min(Math.max(...lines.map((r) => r.right)) + 4, Math.max(...tagged.map((r) => r.right)) + 150);
    const tb = R(document.getElementById('toolbar')), gapBtn = [...document.querySelectorAll('#toolbar button')].find((b) => /^gap/.test(b.textContent.trim()));
    return { bar: { x: tb.left - 4, y: tb.top - 4, width: (gapBtn ? R(gapBtn).right : tb.right) + 8 - tb.left, height: tb.height + 8 },
      lines: { x: left, y: top, width: right - left, height: bottom - top },
      panel: { x: R(sb).left, y: R(sb).top, width: R(sb).width, height: (pre ? R(pre).bottom : R(sb).top + 300) + 12 - R(sb).top } };
  });
  await raw('4-tags');
  say('tagged: ' + JSON.stringify(tagged));
  const tei = await page.evaluate(() => { const A = ME.App; return A.project.pages[A.entries[A.idx].label].boxes.main.slice(); });
  fs.writeFileSync(path.join(RAW, 'a-lines.json'), JSON.stringify(tei, null, 1));

  // ---- 5 · exported as TEI XML
  const dl = path.join(RAW, 'downloads');
  fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl, { recursive: true });
  const cdp = await page.createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  await page.evaluate(() => document.querySelector('[data-action="export"]').click());
  await sleep(600);
  await page.evaluate(() => { const r = document.querySelector('.modal input[name="xp-format"][value="tei-xml"]'); if (r) r.click(); });
  await sleep(500);
  await raw('5-export', '.modal');
  await page.evaluate(() => document.querySelector('.modal [data-action="export-go"]').click());
  await sleep(1500);
  // (the preview of the XML kept short in the picture)
  await page.evaluate(() => { const pre = document.querySelector('.modal pre'); if (pre) pre.style.maxHeight = '230px'; });
  await sleep(200);
  await raw('5-xml', '.modal');
  await button('Download .xml');
  for (let k = 0; k < 40 && !fs.readdirSync(dl).some((f) => f.endsWith('.xml')); k++) await sleep(250);
  const aXml = fs.readdirSync(dl).find((f) => f.endsWith('.xml'));
  say('exported ' + aXml);
  await button('Close');
  await sleep(400);

  // ---- witness B: its XML made from A's, with its own readings; brought in with the same scan, as a transcription
  // one already has
  let xml = fs.readFileSync(path.join(dl, aXml), 'utf8');
  for (const [a, b] of B_READINGS) { if (!xml.includes(a)) say('B: not found in A: ' + a); xml = xml.split(a).join(b); }
  xml = xml.replace(/<note\b[^>]*>[\s\S]*?<\/note>/g, '').replace(/<del\b[^>]*>[\s\S]*?<\/del>/g, '').replace(/<\/?(add|unclear)\b[^>]*>/g, '')
    .replace(/(<idno type="siglum">)A(<\/idno>)/, '$1B$2');
  const bFile = path.join(RAW, 'B.xml');
  fs.writeFileSync(bFile, xml);
  await page.evaluate(() => ME.App.showStart());
  await sleep(800);
  await page.evaluate(() => document.querySelector('[data-action="new-transcription"]').click());
  await dialog('New transcription');
  for (const [words, file] of [['Choose manuscript PDF…', PDF], ['Choose XML…', bFile]]) {
    const [ch] = await Promise.all([page.waitForFileChooser(), page.evaluate((w) => [...document.querySelectorAll('.modal .btn')].find((b) => b.textContent === w).click(), words)]);
    await ch.accept([file]);
    await sleep(400);
  }
  await page.evaluate((title) => {
    const m = document.querySelector('.modal .new-project');
    const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const sec = m.querySelectorAll('section');
    set(sec[1].querySelector('input[placeholder^="e.g. Haim"]'), title);
    set(sec[1].querySelector('input[placeholder="e.g. P1"]'), 'B');
    const nums = sec[2].querySelectorAll('input[type="number"]');
    set(nums[0], '13'); set(nums[nums.length - 1], '100');
    const fol = sec[3].querySelectorAll('input[type="number"]');
    set(fol[0], '2'); set(fol[1], '1');
  }, TITLE);
  await button('Create');
  for (let k = 0; k < 40; k++) {
    await sleep(300);
    if (await page.evaluate(() => !!document.querySelector('.modal-backdrop'))) { await raw('6-b-dialog-' + k, '.modal'); await button('Not now') || await button('Later') || await button('Cancel'); }
    if (await page.evaluate(() => !!(ME.App.project && ME.App.project.meta.siglum === 'B' && Object.values(ME.App.project.pages).some((pg) => pg.boxes && Object.values(pg.boxes).some((ls) => ls.some((l) => l)))))) break;
  }
  // (the question asked after a transcription is brought in: not now)
  if (await waitFor(() => !!document.querySelector('.modal-backdrop'), null, 4000)) { await raw('6-b-calibrate', '.modal'); await button('Cancel'); }
  await sleep(1500);
  await quiet();
  await raw('6-b');

  // ---- 6 · the edition: A and B as witnesses, collated
  await page.evaluate(() => ME.App.showStart());
  await sleep(800);
  await raw('6-start');
  await page.evaluate(() => document.querySelector('[data-action="new-edition"]').click());
  await sleep(500);
  await page.keyboard.type(TITLE);
  await raw('6-new-edition', '.modal');
  await button('OK') || await button('Create');
  await sleep(1200);
  await raw('6-edition');
  await page.evaluate(() => document.querySelector('[data-action="add-witnesses"]').click());
  await sleep(500);
  await raw('6-add', '.modal');
  await button('From this browser…');
  await sleep(600);
  await page.evaluate(() => document.querySelectorAll('.modal .ed-pick input[type="checkbox"]').forEach((c) => { c.checked = true; }));
  await raw('6-pick', '.modal');
  await button('Add');
  await sleep(1500);
  await quiet();
  await raw('6-witnesses');
  await page.evaluate(() => { const b = document.querySelector('[data-action="next-step"]') || document.querySelector('[data-action="step-collate"]'); b.click(); });
  await sleep(1500);
  await raw('6-collate-step');
  await page.evaluate(() => { const b = document.querySelector('#edition-view [data-action="collate"]'); if (b && !b.disabled) b.click(); });
  // which witness is trusted most: A, the one read against the scan here
  if (await dialog('Which witnesses do you trust most?')) {
    await page.evaluate(() => { const up = [...document.querySelectorAll('.modal button')].find((b) => b.textContent.trim() === '↑' && /\bA\b/.test(b.parentElement.textContent.replace(/[↑↓]/g, ''))); if (up) up.click(); });
    await sleep(300);
    await raw('6-trust', '.modal');
    await button('Save and collate');
  }
  await waitFor(() => /collated:|differ/.test((document.querySelector('.ed-status') || {}).textContent || ''), null, 60000);
  await sleep(1500);
  await quiet();
  await raw('6-collated');
  say('status: ' + await page.evaluate(() => (document.querySelector('.ed-status') || {}).textContent));
  await page.evaluate(() => { const b = document.querySelector('.ed-status [data-action="next"]'); if (b) b.click(); });
  await sleep(2000);
  await quiet();
  await raw('6-block');
  // ---- a place decided, in the block of the comment on 1.1, where the witnesses differ most
  const blockBtn = (words) => page.evaluate((w) => { const b = [...document.querySelectorAll('.modal button')].find((x) => x.textContent.trim() === w); if (b) b.click(); return !!b; }, words);
  for (let k = 0; k < 2; k++) { await blockBtn('Block ›'); await sleep(900); }
  await page.keyboard.press('KeyN');
  await sleep(700);
  await raw('6-place');
  await page.keyboard.press('Digit1');
  await sleep(700);
  await page.keyboard.press('KeyN');
  await sleep(700);
  await quiet();
  await raw('6-decided');
  await blockBtn('Apparatus');
  await sleep(900);
  await raw('6-apparatus');
  await button('Close');
  await sleep(800);

  // ---- published, and exported as PDF
  await page.evaluate(() => document.querySelector('[data-action="step-publish"]').click());
  await sleep(1200);
  await quiet();
  await raw('7-publish');
  await page.evaluate(() => document.querySelector('#edition-view [data-action="export"]').click());
  await sleep(800);
  await page.evaluate(() => { const r = document.querySelector('.modal input[name="xp-format"][value="pdf"]'); if (r) r.click(); });
  await sleep(500);
  await raw('7-export', '.modal');
  await page.evaluate(() => document.querySelector('.modal [data-action="export-go"]').click());
  for (let k = 0; k < 120 && !fs.readdirSync(dl).some((f) => f.endsWith('.pdf')); k++) await sleep(250);
  const edPdf = fs.readdirSync(dl).find((f) => f.endsWith('.pdf'));
  say('exported ' + edPdf);
  await sleep(800);
  await raw('7-exported');
  // the PDF's pages, drawn by the app's own pdf.js, for a picture of what was exported
  const pages = await page.evaluate(async (b64) => {
    await ME.PdfView.ensureWorker();
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const doc = await window.pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
    const out = [];
    for (let n = 1; n <= Math.min(doc.numPages, 3); n++) {
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 2.5 });
      const c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height;
      await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      out.push(c.toDataURL('image/png'));
    }
    return { n: doc.numPages, out };
  }, fs.readFileSync(path.join(dl, edPdf)).toString('base64'));
  pages.out.forEach((u, i) => fs.writeFileSync(path.join(RAW, '7-pdf-' + (i + 1) + '.png'), Buffer.from(u.split(',')[1], 'base64')));
  say('the PDF has ' + pages.n + ' pages');

  // ---- the guide's pictures: parts stacked, a long blank run of a page taken out, scaled, written as WebP
  fs.mkdirSync(OUT, { recursive: true });
  const finals = [
    ['1-new', ['1-new-0', '1-new-1', '1-new-2']],
    ['2-read', ['2-read']],
    ['3-correct', ['3-corrected']],
    ['5-xml', ['5-xml']],
    ['6-collate', ['6-decided']],
    ['6-pdf', ['7-pdf-2']],
  ];
  {
    const url = 'data:image/png;base64,' + fs.readFileSync(path.join(RAW, '4-tags.png')).toString('base64');
    const b64 = await page.evaluate(async (url, P, width) => {
      const im = await new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = url; });
      const s = im.naturalWidth / innerWidth, px = (r) => [r.x * s, r.y * s, r.width * s, r.height * s];
      const bar = px(P.bar), lines = px(P.lines), panel = px(P.panel), gap = 24 * s;
      const leftW = Math.max(bar[2], lines[2]), W = leftW + gap + panel[2], H = Math.max(bar[3] + lines[3], panel[3]), k = width / W;
      const cv = document.createElement('canvas'); cv.width = width; cv.height = Math.round(H * k);
      const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.fillStyle = '#f5efe3'; g.fillRect(0, 0, cv.width, cv.height);
      const put = (r, x, y) => g.drawImage(im, r[0], r[1], r[2], r[3], x * k, y * k, r[2] * k, r[3] * k);
      put(bar, 0, 0); put(lines, 0, bar[3]); put(panel, leftW + gap, 0);
      return cv.toDataURL('image/webp', 0.75).split(',')[1];
    }, url, tagsParts, WIDTH);
    fs.writeFileSync(path.join(OUT, '4-tags.webp'), Buffer.from(b64, 'base64'));
    say('written 4-tags.webp, ' + Math.round(Buffer.from(b64, 'base64').length / 1024) + ' KB');
  }
  for (const [name, parts] of finals) {
    const urls = parts.map((r) => 'data:image/png;base64,' + fs.readFileSync(path.join(RAW, r + '.png')).toString('base64'));
    const b64 = await page.evaluate(async (urls, width, squeeze, q) => {
      const imgs = await Promise.all(urls.map((u) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = u; })));
      // of a page of the PDF, the long blank run between the text and its apparatus taken out (3 % of the page kept
      // on either side of the cut)
      const rows = (im) => {
        const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
        const g = c.getContext('2d'); g.drawImage(im, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data, ink = [];
        for (let y = 0; y < c.height; y++) { let any = false; for (let x = 0; x < c.width && !any; x += 2) if (d[(y * c.width + x) * 4] < 200) any = true; ink.push(any); }
        let best = [0, 0];
        for (let y = 0, s = -1; y <= ink.length; y++) { if (y < ink.length && !ink[y]) { if (s < 0) s = y; } else if (s >= 0) { if (y - s > best[1] - best[0]) best = [s, y]; s = -1; } }
        return best;
      };
      const pieces = [];
      for (const im of imgs) {
        const [a, b] = squeeze ? rows(im) : [0, 0];
        if (b - a > im.naturalHeight * 0.1) { const keep = Math.round(im.naturalHeight * 0.03); pieces.push([im, 0, a + keep], [im, b - keep, im.naturalHeight]); }
        else pieces.push([im, 0, im.naturalHeight]);
      }
      const W = Math.max(...imgs.map((im) => im.naturalWidth)), k = width / W;
      const H = pieces.reduce((t, [, y0, y1]) => t + Math.round((y1 - y0) * k), 0);
      const cv = document.createElement('canvas'); cv.width = width; cv.height = H;
      const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, width, H);
      let y = 0;
      for (const [im, y0, y1] of pieces) { const h = Math.round((y1 - y0) * k); g.drawImage(im, 0, y0, im.naturalWidth, y1 - y0, 0, y, Math.round(im.naturalWidth * k), h); y += h; }
      return cv.toDataURL('image/webp', q).split(',')[1];
    }, urls, WIDTH, name === '6-pdf', name === '2-read' ? 0.62 : 0.75);
    fs.writeFileSync(path.join(OUT, name + '.webp'), Buffer.from(b64, 'base64'));
    say('written ' + name + '.webp, ' + Math.round(Buffer.from(b64, 'base64').length / 1024) + ' KB');
  }

  if (page.errors.length) say('errors in the page: ' + page.errors.join(' | '));
  const total = fs.readdirSync(OUT).reduce((t, f) => t + fs.statSync(path.join(OUT, f)).size, 0);
  say('the guide\'s pictures: ' + Math.round(total / 1024) + ' KB in all (the release zip must stay under 2 MB: t-package). Now run node tools/precache.mjs');
  await browser.close();
  server.close();
})().catch((e) => { console.log('crashed: ' + e.stack); process.exit(1); });
