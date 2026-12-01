// The start screen and the transcription screen, made lighter: three actions to begin with, one Open… that knows a
// project file, an XML transcription and an edition package; a top bar of a few controls; the PDF's view in a menu;
// and the Manuscript tab in folds.
const fs = require('fs'), path = require('path');
const { launch, sleep, checks, WORK, SAMPLE, crashed } = require('./h');

(async () => {
  const T = checks('A lighter start and transcription screen');
  const { browser, page } = await launch('tidy', { level: 'simple' });
  const start = await page.evaluate(() => ({ actions: [...document.querySelectorAll('.start-actions .btn')].map((b) => b.textContent.trim()), tagline: document.querySelector('.tagline').textContent, old: !!document.getElementById('btn-import') || !!document.getElementById('btn-import-edition') }));
  T.check('the start screen has three actions: New transcription, New edition, Open a backup or file…', start.actions.join('|') === '＋ New transcription|＋ New edition|Open a backup or file…' && !start.old, start);
  T.check('and says what Manuscribe is for in any language', /any script/.test(start.tagline) && !/Sanskrit/.test(start.tagline), start.tagline);
  // Open…, with each kind of file
  const dir = path.join(WORK, 'tidy'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const projectJson = await page.evaluate(() => { const p = ME.Model.upgrade(ME.Model.newProject({ meta: { title: 'Opened', siglum: 'O' }, layoutType: 'linear', lines: { main: 4 }, folios: {} })); p.pages = { '1r': { boxes: { main: ['पहिला', '', '', ''] } } }; return JSON.stringify({ project: p }); });
  fs.writeFileSync(path.join(dir, 'opened.json'), projectJson);
  fs.writeFileSync(path.join(dir, 'opened.xml'), '<TEI xmlns="http://www.tei-c.org/ns/1.0"><teiHeader/><text><body><p xml:id="p1"><pb n="0001_1"/><lb n="1"/>राम</p></body></text></TEI>');
  const open = async (file) => { const [ch] = await Promise.all([page.waitForFileChooser(), page.click('#btn-open')]); await ch.accept([file]); await sleep(1200); };
  await open(path.join(dir, 'opened.json'));
  T.check('Open… opens a project file', await page.evaluate(() => !!ME.App.project && ME.App.project.meta.title === 'Opened' && !document.body.classList.contains('no-project')));
  // the transcription screen
  const vis = (sel) => page.evaluate((sel) => { const root = document.querySelector(sel); const v = (e) => { const r = e.getBoundingClientRect(); const shut = e.closest('details'); return r.width > 0 && r.height > 0 && !e.closest('[hidden]') && !(shut && !shut.open && !e.closest('summary')); }; return [...root.querySelectorAll('button, select, input, summary, textarea')].filter(v).map((e) => e.textContent.trim() || e.getAttribute('aria-label') || e.tagName); }, sel);
  const bar = await vis('#topbar');
  T.check('the top bar has at most 7 controls, with Export… and no Backup or Layout (' + bar.length + ')', bar.length <= 7 && bar.includes('Export…') && !bar.includes('Backup') && !bar.some((b) => /Layout/.test(b)), bar);
  const pdfBar = await page.evaluate(() => { const m = document.querySelector('.pdf-view'); return m ? [...m.querySelectorAll('.menu-items .pbtn')].map((b) => b.textContent.trim()) : null; });
  T.check('the PDF’s Leaf, Rotate, Brightness and Segmenter’s lines are in one View menu', pdfBar && pdfBar.length === 4 && /Leaf/.test(pdfBar[0]) && /Rotate/.test(pdfBar[1]) && /Brightness/.test(pdfBar[2]) && /Segmenter’s lines/.test(pdfBar[3]), pdfBar);
  // the brightness box on a computer: Apply keeps what was chosen and puts it away, as Esc does
  const bright = await page.evaluate(async () => {
    const w = (ms) => new Promise((r) => setTimeout(r, ms));
    const pop = document.getElementById('filters-pop'), apply = document.getElementById('f-done');
    document.getElementById('btn-filters').click(); await w(100);
    const shown = !pop.hidden, label = apply.textContent, visible = apply.getBoundingClientRect().height > 0;
    const b = document.getElementById('f-b'); b.value = 130; b.dispatchEvent(new Event('input')); apply.click(); await w(50);
    const kept = ME.App.project.ui.filters.b === 130 && pop.hidden;
    document.getElementById('btn-filters').click(); await w(50);
    pop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(50);
    const esc = pop.hidden;
    b.value = 100; b.dispatchEvent(new Event('input'));
    return { shown, label, visible, kept, esc };
  });
  T.check('on a computer the brightness box has Apply, which keeps the brightness chosen and puts the box away; Esc puts it away too', bright.shown && bright.label === 'Apply' && bright.visible && bright.kept && bright.esc, bright);
  // the help (F1) lists the recognition keys, the scan's click and the keys of an edition, and opens the short guide;
  // the guide is between Settings and the help in the top bar too
  const help = await page.evaluate(async () => {
    const w = (ms) => new Promise((r) => setTimeout(r, ms));
    const shut = async () => { document.querySelector('.modal-head .icon-btn').click(); await w(100); };
    document.getElementById('btn-help').click(); await w(150);
    const m = document.querySelector('.modal'), text = m.innerText, heads = [...m.querySelectorAll('h3')].map((h) => h.textContent);
    [...m.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'The guide').click(); await w(150);
    const g = document.querySelector('.modal'), title = g.querySelector('.modal-head h2').textContent, steps = [...g.querySelectorAll('.guide-step h3')].map((h) => h.textContent);
    const examples = g.querySelectorAll('.guide-ex').length;
    // its pictures, loaded (they are shipped in app/img/guide and precached)
    const imgs = [...g.querySelectorAll('img.guide-shot')];
    for (const im of imgs) { im.loading = 'eager'; if (!im.complete) await new Promise((r) => { im.onload = im.onerror = r; }); }
    const shots = { n: imgs.length, loaded: imgs.filter((im) => im.naturalWidth > 0).length, alt: imgs.every((im) => im.alt.length > 20), steps: [...g.querySelectorAll('.guide-step')].map((st) => st.querySelectorAll('img').length).join('') };
    await shut();
    document.getElementById('btn-guide').click(); await w(150);
    const again = !!document.querySelector('.modal .guide'); await shut();
    const ids = [...document.querySelectorAll('#topbar button')].map((b) => b.id), at = ids.indexOf('btn-guide');
    return { heads, j: /Recognise folio sides/.test(text), y: /Accept every line proposed/.test(text), scan: /Click on the scan/.test(text), text: /Make the proposed reading your decision/.test(text), table: /Merge with the next column/.test(text), title, steps, examples, shots, again, between: at > 0 && ids[at - 1] === 'btn-settings' && ids[at + 1] === 'btn-help' };
  });
  T.check('the help lists recognition (J, Y, ⇧Y), the click on the scan, and the keys of an edition’s text and letter table', help.heads.includes('Recognition and the scan') && help.heads.includes('In an edition') && help.j && help.y && help.scan && help.text && help.table, help);
  T.check('its The guide opens a short guide of seven steps, from the PDF to the edition, with examples; Guide in the top bar, between ⚙ and ?, opens it too', help.title === 'A short guide' && help.steps.length === 7 && /^1Bring in the manuscript/.test(help.steps[0]) && /edition/.test(help.steps[5]) && help.examples >= 5 && help.again && help.between, help);
  T.check('the guide shows a picture of each of its first six steps (two of the edition), every one loaded and described', help.shots.steps === '1111120' && help.shots.loaded === help.shots.n && help.shots.n === 7 && help.shots.alt, help.shots);
  await page.evaluate(() => document.querySelector('[data-tab="ms"]').click());
  await sleep(300);
  const ms = await vis('#tab-ms');
  const folds = await page.evaluate(() => [...document.querySelectorAll('#tab-ms .ms-fold > summary')].map((x) => x.textContent));
  T.check('the Manuscript tab is in folds: About, Folios, Bring in text, Project file', ['About the manuscript', 'Folios and numbering', 'Bring in text', 'Project file and backups'].every((f) => folds.includes(f)), folds);
  const about = await page.evaluate(() => { const d = document.querySelector('#tab-ms .ms-fold'); return [...d.querySelectorAll('input, select, textarea')].length; });
  const outside = ms.length - about;
  T.check('besides the manuscript’s own fields, the tab shows at most 12 controls (' + outside + ')', outside <= 12, ms);
  await page.evaluate(() => { const d = [...document.querySelectorAll('#tab-ms .ms-fold')].find((x) => /Folios/.test(x.textContent)); d.open = true; });
  // the language of the text and the script of the manuscript: every one of ISO in the suggestions, Sanskrit and sa-Deva
  // first; the scripts follow the language
  const ml = await page.evaluate(async () => {
    const inp = (n) => document.querySelector('#tab-ms input[data-n="' + n + '"]'), opts = (i) => [...document.getElementById(i.getAttribute('list')).options];
    const lang = inp('language'), script = inp('script');
    const out = { langs: opts(lang).length, firstLang: opts(lang)[0].value, scripts: opts(script).length, firstScripts: opts(script).slice(0, 3).map((o) => o.value).join(','), label: opts(script)[0].label, ph: lang.placeholder + ',' + script.placeholder };
    const was = lang.value;
    lang.value = 'Hebrew'; lang.dispatchEvent(new Event('change', { bubbles: true }));
    out.hebrew = opts(script)[0].value;
    lang.value = was; lang.dispatchEvent(new Event('change', { bubbles: true }));
    return out;
  });
  T.check('the Manuscript tab suggests every language (' + ml.langs + ') and script (' + ml.scripts + '), Sanskrit and sa-Deva first; Hebrew brings he-Hebr first', ml.langs > 600 && ml.firstLang === 'Sanskrit' && ml.scripts > 150 && ml.firstScripts === 'sa-Deva,sa-Shrd,sa-Newa' && ml.label === 'Sanskrit in Devanagari' && ml.ph === 'Sanskrit,sa-Deva' && ml.hebrew === 'he-Hebr', ml);
  T.check('the default layout is chosen in the Folios fold', await page.evaluate(() => !![...document.querySelectorAll('#tab-ms .ms-fold[open] select')].find((s) => [...s.options].some((o) => o.value === 'pancapatha'))));
  // Open… with an XML transcription: a new transcription, from it
  await page.evaluate(() => ME.App.showStart());
  await sleep(400);
  T.check('the start screen offers the short guide to someone new', await page.evaluate(async () => { document.getElementById('btn-start-guide').click(); await new Promise((r) => setTimeout(r, 150)); const ok = !!document.querySelector('.modal .guide'); document.querySelector('.modal-head .icon-btn').click(); await new Promise((r) => setTimeout(r, 100)); return ok; }));
  await open(path.join(dir, 'opened.xml'));
  const nl = await page.evaluate(() => {
    const m = document.querySelector('.modal'), sel = [...m.querySelectorAll('.lang-pick select')][0], script = sel.closest('.row2').querySelectorAll('select')[1];
    const out = { first: sel.options[0].value + ':' + sel.options[0].text, n: sel.options.length, script: script.value };
    sel.value = 'he'; sel.dispatchEvent(new Event('change')); out.he = script.value;
    sel.value = 'sa'; sel.dispatchEvent(new Event('change'));
    return out;
  });
  T.check('New transcription offers every language (' + nl.n + '), Sanskrit first; Hebrew is typed in Hebrew', nl.first === 'sa:Sanskrit' && nl.n > 600 && nl.he === 'Hebr', nl);
  T.check('Open… with XML starts a new transcription from it', await page.evaluate(() => { const m = document.querySelector('.modal'); return !!m && /opened\.xml/.test(m.innerText); }));
  await page.evaluate(() => { const b = [...document.querySelectorAll('.modal-foot .btn')].find((x) => /cancel/i.test(x.textContent)) || document.querySelector('.modal-head .icon-btn'); if (b) b.click(); });
  await sleep(300);
  // tags as they look: the Tag tab's legend in the tags' own colours; a vowel sign highlighted alone with no margin (Chrome
  // would break its akṣara); a correction that is a lone sign on a blank base, not a dotted circle
  const looks = await page.evaluate(async () => {
    const p = ME.Model.upgrade(ME.Model.newProject({ meta: { title: 'Looks', siglum: 'L' }, layoutType: 'linear', lines: { main: 3 }, folios: {} }));
    p.pdf = { name: 'x.pdf', pages: 1 };
    p.pages = { '1r': { boxes: { main: ['कुर<hi>ि</hi> <del>पद</del>', 'क<choice><orig>ा</orig><corr>ि</corr></choice>म्', ''] } } };
    await ME.Store.putProject(p); await ME.App.open(p.id); await new Promise((r) => setTimeout(r, 300));
    const hi = document.querySelector('#editor-pane .t-hi'), corr = document.querySelector('#editor-pane .t-corr .float');
    const ink = getComputedStyle(document.body).getPropertyValue('--ink');
    const legend = Array.from(document.querySelectorAll('.legend-sample')).map((s) => ({ c: [...s.classList].find((k) => /^t-/.test(k)), color: getComputedStyle(s).color }));
    const del = legend.find((x) => x.c === 't-del'), hiL = legend.find((x) => x.c === 't-hi');
    return { hiSigns: hi.classList.contains('signs-only'), hiMargin: getComputedStyle(hi).marginLeft, corr: corr && corr.textContent.charCodeAt(0).toString(16),
      del: del && del.color, hiLegend: hiL && hiL.color, delOnLine: getComputedStyle(document.querySelector('#editor-pane .t-del')).color, n: legend.length };
  });
  T.check('tags look as described: the Tag tab’s legend in the tags’ own colours, a highlighted vowel sign without a margin that would break its akṣara, a corrected lone sign on a blank base',
    looks.hiSigns && looks.hiMargin === '0px' && looks.corr === 'a0' && looks.n > 5 && looks.del === looks.delOnLine && looks.hiLegend === 'rgb(192, 50, 31)', looks);
  // undo belongs to its project and side: a step of project A's 1r is not undone into project B's 1r; and only the
  // sides used last keep their steps
  const undo = await page.evaluate(async () => {
    const w = (ms) => new Promise((r) => setTimeout(r, ms));
    const mk = async (title) => {
      const p = ME.Model.upgrade(ME.Model.newProject({ meta: { title, siglum: title[0] }, layoutType: 'linear', lines: { main: 2 }, folios: { sidesPerPage: 1 } }));
      p.pdf = { name: 'x.pdf', pages: 14 }; p.pages = {};
      for (const e of ME.Model.entries(p)) p.pages[e.label] = { boxes: { main: ['text of ' + title + ' ' + e.label, ''] } };
      await ME.Store.putProject(p); return p;
    };
    const A = await mk('Alpha'), B = await mk('Beta');
    await ME.App.open(A.id); await w(300);
    const first = ME.App.entries[0].label;
    ME.Editor.capture('edit'); ME.App.project.pages[first].boxes.main[0] = 'changed in Alpha';
    await ME.App.open(B.id); await w(300);
    ME.Editor.undo(); await w(100);
    const bText = ME.App.project.pages[first].boxes.main[0];
    // a step on each of 14 sides of B
    for (let k = 0; k < ME.App.entries.length; k++) { ME.App.go(k); await w(30); ME.Editor.capture('edit'); }
    return { bText, want: 'text of Beta ' + first, size: ME.Editor.undoSize ? ME.Editor.undoSize() : {} };
  });
  T.check('undo belongs to its project: a step taken in one project’s 1r is not undone into another’s; only the twelve sides used last keep their steps',
    undo.bText === undo.want && undo.size.sides === 12 && undo.size.steps === 12, undo);
  // a long transcription's HTML page: its script before the folios, each folio sized as soon as it is read, the lines of
  // a folio measured only as it comes near, and folios far off not drawn until then
  const big = await page.evaluate(async () => {
    const n = 60, p = ME.Model.upgrade(ME.Model.newProject({ meta: { title: 'Long', siglum: 'G' }, layoutType: 'linear', lines: { main: 6 }, folios: { sidesPerPage: 1 } }));
    p.pdf = { name: 'x.pdf', pages: n };
    p.pages = {};
    for (const e of ME.Model.entries(p)) p.pages[e.label] = { boxes: { main: ['धर्मक्षेत्रे कुरुक्षेत्रे समवेता युयुत्सवः ' + e.label, 'मामकाः पाण्डवाश्चैव किमकुर्वत सञ्जय', '', '', '', ''] } };
    const r = await ME.Export.html(p, {});
    const h = r.html, firstLeaf = h.indexOf('<section class="leaf"'), script = h.indexOf('window.ME = {};');
    return { html: h, folios: r.folios, scriptFirst: script > 0 && script < firstLeaf, perLeaf: (h.match(/<\/section><script>__leaf\(document\.currentScript\.previousElementSibling\)<\/script>/g) || []).length };
  });
  const viewerPage = await browser.newPage();
  await viewerPage.setViewport({ width: 1100, height: 800 });
  await viewerPage.setContent(big.html);
  await sleep(600);
  const shown = await viewerPage.evaluate(() => {
    const fs = Array.from(document.querySelectorAll('.folio'));
    return { n: fs.length, sized: fs.every((f) => f.style.getPropertyValue('--fs') !== '' || f.style.width !== ''), firstDone: !!fs[0]._done, lastDone: !!fs[fs.length - 1]._done,
      cv: getComputedStyle(document.querySelector('.leaf')).contentVisibility || '', jump: document.getElementById('jump').options.length };
  });
  await viewerPage.close();
  T.check('a long transcription’s HTML page (' + big.folios + ' folios) has its script before the folios and sizes each as soon as it is read; the lines of the first are measured, those of the last only when it comes near, and folios far off are not drawn until then',
    big.scriptFirst && big.perLeaf === big.folios && shown.n === big.folios && shown.sized && shown.firstDone && !shown.lastDone && (shown.cv === 'auto' || shown.cv === '') && shown.jump === big.folios, { big: { folios: big.folios, scriptFirst: big.scriptFirst, perLeaf: big.perLeaf }, shown });
  // a pañcapāṭha's side columns: room at each side of their lines, on screen and in the HTML page
  const pan = await page.evaluate(async () => {
    const p = ME.Model.upgrade(ME.Model.newProject({ meta: { title: 'Pan', siglum: 'P' }, layoutType: 'pancapatha', lines: { main: 4, top: 2, bottom: 2, left: 6, right: 6 }, folios: {} }));
    p.pdf = { name: 'x.pdf', pages: 1 };
    p.pages = { '1r': { boxes: { main: ['मूलम्'], top: ['उपरि'], bottom: ['अधः'], left: ['वामपार्श्वे टीका'], right: ['दक्षिणपार्श्वे टीका'] } } };
    await ME.Store.putProject(p); await ME.App.open(p.id); await new Promise((r) => setTimeout(r, 400));
    const pad = (box) => { const l = document.querySelector('#editor-pane .box-' + box + ' .line'), s = getComputedStyle(l); return { l: parseFloat(s.paddingLeft), r: parseFloat(s.paddingRight), fs: parseFloat(s.fontSize) }; };
    const html = (await ME.Export.html(p, {})).html;
    return { left: pad('left'), right: pad('right'), main: pad('main'), html: /\.layout-pancapatha \.box-left \.line, \.layout-pancapatha \.box-right \.line[^{]*\{ padding-inline: 1\.5em; \}/.test(html) };
  });
  const room = (x) => x.l > 0 && Math.abs(x.l - 1.5 * x.fs) < 0.5 && Math.abs(x.r - x.l) < 0.5;
  T.check('in a pañcapāṭha the lines of the left and right columns have about two akṣaras of room at each side (the main text\'s none), and the HTML page the same', room(pan.left) && room(pan.right) && pan.main.l === 0 && pan.html, pan);
  if (fs.existsSync(SAMPLE)) {
    await open(SAMPLE);
    T.check('Open… with an edition package opens the edition', await page.evaluate(() => !!ME.Edition.current && !document.getElementById('edition-view').hidden));
  } else T.skip('Open… with an edition package', 'the owner’s package is not on this computer');
  T.done(page);
  await browser.close();
})().catch(crashed);
