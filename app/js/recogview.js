'use strict';
/* Recognition in Manuscribe: a folio side read in this browser, by the models of the recognition pack kept here
   (recogpack.js), in a worker (recogworker.js), its lines brought in as proposed lines through htr.js, never over
   what has been typed; and the consent and the contribution of corrected lines for training the models.

   settingsPanel()       Settings › Recognition: the pack (fetched from the site, or read from files on disk; what it
                         is, what its models learned from), how it runs, and the training question asked once of the user
   folioSection()        the Folio tab's "Recognise this side…"
   recognise()           this side, or this and the next ones (the others in the background, RV.background, while the
                         editor is used): rendered from the PDF at the scale the segmenter learned from, read, and
                         proposed (the toolbar's Recognise, the command palette, the tag key with J); each side read is
                         marked 'OCR: recognised, not yet read', and given blocks from its rows where none were drawn
                         on it; a proofread side is read again only with its editor's leave, its text then replaced
   recogniseWhole()      every folio side, this one first and the rest in the background; offerWhole() asks after a
                         manuscript is imported
   msFold(p)             the Manuscript tab's fold: what was read here, the manuscript's consent, the contribution
   askConsent(p)         the per-manuscript question; withdraw(p), with the request that withdraws the lines sent
   contribute(p)         the corrected lines chosen, and the folio sides that can teach the segmenter
                         (sideForSegmenter: blocks drawn, each holding as many lines of text as it was given), sealed
                         (sealedPackages) to the key the models' site publishes (contribute.json), saved, and the issue
                         form of the inbox it names opened on GitHub, filled in, for the user to attach them to: nothing
                         leaves this browser but as a file the user sends. Every package names the manuscript's language
                         and script (scriptOf), so that no model of one learns from another's.
   CONSENT               the consent text, approved by the maintainer: version 4 (29 November 2026) gives lines and
                         whole folio sides, and says that the language model learns from the texts (version 1 gave
                         lines only; 2 added sides; 3 named CC BY-NC-SA); a new wording gets a new version and is a draft
                         (approved: false) until it is approved: nothing is then asked and nothing can be contributed

   A proposed line read here keeps where it was cut from (pg.proposed[box][i].cut: its baseline and outline in the
   rendered side, and how the side was rendered; for a line found as a box, its band `a` and, for a column, `v`), so
   that once corrected and accepted its line image can be cut again for a contribution. The manuscript's consent is kept in the project (p.consent: the answer, its date, the wording's
   version, the confirmation of the right to share, and a history), so it travels with backups and packages. */
(function (ME) {
  const { U, UI, Model } = ME;
  const RV = {};
  const SOFTWARE = 'Manuscribe recognition';
  const App = () => ME.App;
  const Pack = () => ME.RecogPack;
  const MB = (b) => (b / 1e6).toFixed(1) + ' MB';
  // the layouts whose blocks the segmenter finds, by Manuscribe's own names (Model.LAYOUTS: 'pancapatha'; the
  // reference's name for it, 'panchapatha', is RecogPage.layoutOf's, and is what a contributed side says)
  const READ_LAYOUTS = ['linear', 'tripatha', 'pancapatha'];
  // the layouts whose blocks and line counts come from the rows found (a codex's two columns as well: its rows divided
  // between them, columnsOf); the segmenter learns only from READ_LAYOUTS' sides
  const PLACE_LAYOUTS = READ_LAYOUTS.concat(['columns']);

  /* A side in two columns read as one block (its rows in reading order, the left column's first): the rows divided at
     the widest gap between their middles across the page, which is the gutter where both columns have rows; the rows
     of one column only stay in the first. -> res with boxes {main, col2} */
  RV.columnsOf = function (res) {
    const rows = (res.boxes && res.boxes.main) || [];
    if (rows.length < 2 || (res.boxes.col2 && res.boxes.col2.length)) return res;
    const mid = (r) => { const xs = r.baseline.map((q) => q[0]); return (Math.min(...xs) + Math.max(...xs)) / 2; };
    const xs = rows.map(mid).sort((a, b) => a - b);
    let at = -1, widest = 0;
    for (let k = 1; k < xs.length; k++) if (xs[k] - xs[k - 1] > widest) { widest = xs[k] - xs[k - 1]; at = k; }
    // a gutter lies between columns: the middles of two columns' rows are at least half a row's length apart (those of
    // one column's rows a few px)
    const lens = rows.map((r) => { const x = r.baseline.map((q) => q[0]); return Math.max(...x) - Math.min(...x); }).sort((a, b) => a - b);
    if (at < 0 || widest < 0.5 * lens[lens.length >> 1]) return res;
    const cut = (xs[at - 1] + xs[at]) / 2;
    return Object.assign({}, res, { boxes: Object.assign({}, res.boxes, { main: rows.filter((r) => mid(r) < cut), col2: rows.filter((r) => mid(r) >= cut) }) });
  };
  // a model's run: Manuscribe's own name it by the folder it was trained in; an adapted one by its source's name
  const runOf = (man, k) => {
    const mod = man.models[k], s = mod && mod.source;
    if (s && typeof s === 'object') return s.name || mod.run || k;
    return (mod && mod.run) || String(s || '').split('/').slice(-2, -1)[0] || k;
  };

  // the licences of a pack's weights, from its manifest: one, or each model's (packs made before 27 November 2026 name
  // none per model: CC BY-SA 4.0 throughout)
  const licencesOf = (man) => {
    const lic = {};
    for (const [k, m] of Object.entries((man && man.models) || {})) lic[k] = m.licence || 'CC BY-SA 4.0';
    const lm = man && man.lm && (man.lm.components || []).find((c) => c.licence);
    if (man && man.lm) lic['language model'] = lm ? lm.licence : 'CC BY-SA 4.0';
    const by = {};
    for (const [k, v] of Object.entries(lic)) (by[v] = by[v] || []).push(k);
    const keys = Object.keys(by);
    return keys.length <= 1 ? (keys[0] || 'CC BY-SA 4.0') : keys.map((v) => by[v].join(', ') + ' ' + v).join('; ');
  };
  RV.licencesOf = licencesOf;

  /* ---------- the consent text ---------- */

  RV.CONSENT = {
    version: '5',
    date: '2026-11-29',
    // approved by the maintainer; the inbox takes packages given on the wordings its approved.json lists. Wording 1
    // (24 November 2026) gave lines only; wording 2 gives folio sides as well, and names the language and script;
    // wording 3 (27 November 2026) names the models' new licence, CC BY-NC-SA 4.0 (1 and 2 named CC BY-SA 4.0);
    // wording 4 (29 November 2026) says that the language model learns from the corrected texts too, and what of them
    // its published counts keep; wording 5 (the same day) that the segmenter and the recogniser learn from the
    // manuscripts of the same script, whatever their language, and the language model from the texts of the same
    // language, whatever their script, converted first into one script. 1 to 4 are no longer taken: no package was
    // given on them
    approved: true,
    title: 'Corrected lines and folio sides for training the recognition models',
    paragraphs: [
      'Manuscribe reads manuscript pages with recognition models that run in this browser. The models read better when they learn from pages that people have read and corrected. You may choose to give the corrected lines and folio sides of this manuscript for that.',
      'What is given: for each line that Manuscribe read and you accepted after correcting it, the image of that line as Manuscribe cut it from the scan, its text as you corrected it, the text the model first proposed, the folio side and block it belongs to, and which model read it. And for each folio side whose blocks you have drawn on that side itself (Calibrate, not a calibration applied to the whole manuscript) and whose every block holds as many lines of text as you gave it, the image of that whole side as Manuscribe draws it from the scan, the blocks you drew and the number of lines in each. With them, the language and script of the manuscript, as you state them below. Not the PDF itself, not your notes or markup, not other manuscripts.',
      'How it is given: never automatically. “Contribute corrected lines” makes a file (a zip) and seals the lines and the images in it, so that only the maintainer of the models can open them. You send it yourself, by attaching it to a new issue in the GitHub repository drdhaval2785/manuscribe-contributions, which Manuscribe opens for you (a GitHub account is needed). That issue is public: it shows the name you give this manuscript below, its language and script, the number of lines and folio sides, the date and wording of this consent, and your GitHub account, but not the lines or the images. They are kept by the maintainer of the models, who can be written to at drdhaval2785@gmail.com.',
      'How it is used: only to train the recognition models, each from what is of its kind. The line segmenter (which finds the lines on a page) and the line recogniser (which reads them) learn from the manuscripts written in the same script as this one, whatever their language: a recogniser of Devanagari, for instance, from Sanskrit, Hindi and Marathi manuscripts in Devanagari. The language model (which learns from the corrected texts how a language runs, letter by letter, and so helps the recogniser choose between two letters) learns from the texts in the same language as this one, whatever their script, each first converted into the one script in which the models of that language keep their texts: a Sanskrit text in Śāradā, for instance, into Devanagari for the Sanskrit model. The lines and pages of one script never train another script’s segmenter or recogniser, nor the texts of one language another language’s model. The models trained on them are published under CC BY-NC-SA 4.0 (free to share and adapt for non-commercial use, with attribution, under the same terms), and each model’s card names the manuscripts it learned from, this one included, by the name you give below. The images are not republished, nor the texts as they stand; but the language model, published with the other models, keeps counts of the short runs of letters (six at most) in the texts it learned from, from which phrases of a text could be pieced together.',
      'Your rights: give them only if you have the right to share these images, of lines and of whole folio sides, for this purpose. Many libraries restrict the reuse of their scans.',
      'Withdrawing: you can withdraw at any time in the Manuscript tab; nothing more is contributed after that. For lines and sides already sent, Manuscribe opens a withdrawal request in the same repository (without a GitHub account, write to drdhaval2785@gmail.com): they are then deleted from the store of contributions and left out of every model trained after the withdrawal. Models already trained on them while the consent was given remain, and are not withdrawn.',
    ],
    question: 'May the corrected lines and folio sides of this manuscript be used to train the recognition models?',
    rights: 'I have the right to share these images (of lines and of whole folio sides) for this purpose.',
    // the wordings that give folio sides, not lines only
    sides: ['2', '3', '4', '5'],
  };
  // the language and script tags (BCP 47: language-Script) offered for a manuscript, as in the Manuscript tab
  RV.SCRIPTS = ['sa-Deva', 'sa-Shrd', 'sa-Newa', 'sa-Beng', 'sa-Gujr', 'sa-Mlym', 'sa-Telu', 'sa-Knda', 'sa-Taml', 'sa-Gran', 'sa-Orya', 'sa-Sidd', 'pra-Deva', 'pi-Sinh', 'hi-Deva', 'mr-Deva', 'ne-Deva', 'gu-Gujr', 'bn-Beng', 'ta-Taml', 'te-Telu', 'kn-Knda', 'ml-Mlym', 'or-Orya', 'pa-Guru', 'bo-Tibt'];
  RV.TAG = /^[a-z]{2,3}-[A-Z][a-z]{3}$/;
  const tagOf = (p) => { const t = (p && p.meta && p.meta.script) || ''; return RV.TAG.test(t) ? t : ''; };
  const DRAFT_NOTE = 'The consent text is a draft awaiting the maintainer’s approval: until it is approved, the question is not asked and nothing can be contributed.';
  // where contributions go, as the consent text names it (the models' site, contribute.json, says it again, with the key)
  RV.INBOX = { inbox: 'drdhaval2785/manuscribe-contributions', email: 'drdhaval2785@gmail.com' };
  const inboxOf = () => Object.assign({}, RV.INBOX, (Pack() && Pack().prefs().contribute) || {});
  // a new issue in the inbox with its form filled in (form: contribution or withdrawal)
  RV.issueUrl = (inbox, form, fields) => 'https://github.com/' + inbox + '/issues/new?' + new URLSearchParams(Object.assign({ template: form + '.yml' }, fields)).toString();
  const openUrl = (url) => window.open(url, '_blank', 'noopener');
  const sentIds = (p) => [...new Set(((p.consent && p.consent.history) || []).filter((h) => h.what === 'contributed').flatMap((h) => h.ids || []))];

  RV.consentRecord = (p) => (p && p.consent && p.consent.training) || null;
  function record(p, what, extra) {
    p.consent = p.consent || { history: [] };
    p.consent.history = p.consent.history || [];
    const date = new Date().toISOString();
    p.consent.history.push(Object.assign({ date, what, wording: RV.CONSENT.version }, extra && extra.history));
    if (extra && extra.training) p.consent.training = Object.assign({ date, wording: RV.CONSENT.version }, extra.training);
    App().changed();
  }
  const consentText = () => U.el('div', { class: 'recog-consent' },
    RV.CONSENT.approved ? null : U.el('p', { class: 'recog-draft' }, 'DRAFT (' + RV.CONSENT.version + '). ' + DRAFT_NOTE),
    RV.CONSENT.paragraphs.map((t) => U.el('p', null, t)));

  RV.showConsentText = () => UI.modal({ title: RV.CONSENT.title, body: consentText(), wide: true });

  const msName = (p) => { const m = p.meta || {}; return [m.repository, m.shelfmark, m.title].filter(Boolean).join(', ') || m.siglum || 'this manuscript'; };

  RV.askConsent = async function (p) {
    if (!RV.CONSENT.approved) { U.toast(DRAFT_NOTE, 'warn', 7000); return null; }
    const rights = U.el('input', { type: 'checkbox', 'data-recog': 'rights' });
    const name = U.el('input', { type: 'text', value: msName(p), 'aria-label': 'Name in the model cards' });
    const list = U.el('datalist', { id: 'recog-scripts' }, RV.SCRIPTS.map((t) => U.el('option', { value: t })));
    const tag = U.el('input', { type: 'text', value: tagOf(p) || 'sa-Deva', list: 'recog-scripts', 'data-recog': 'script', 'aria-label': 'Language and script of the manuscript' });
    const err = U.el('div', { class: 'field-error' });
    const body = U.el('div', null, consentText(),
      U.el('p', null, U.el('strong', null, RV.CONSENT.question)),
      U.el('label', { class: 'field checkbox' }, rights, U.el('span', null, RV.CONSENT.rights)),
      U.el('label', { class: 'field' }, U.el('span', null, 'How the model cards name this manuscript'), name),
      U.el('label', { class: 'field' }, U.el('span', null, 'Language and script of the manuscript (as sa-Deva: Sanskrit in Devanagari; ta-Taml: Tamil in Tamil script)'), tag, list), err);
    const v = await UI.modal({ title: RV.CONSENT.title, body, wide: true, className: 'recog-consent-dialog', buttons: [
      { label: 'No', value: 'no', kind: 'ghost' },
      { label: 'Yes, they may', value: 'yes', kind: 'primary', validate: () => { const ok = rights.checked && name.value.trim() && RV.TAG.test(tag.value.trim()); err.textContent = ok ? '' : 'Confirm that you have the right to share the images, give the manuscript a name, and state its language and script as a tag like sa-Deva.'; return !!ok; } }] });
    if (v === 'yes') record(p, 'yes', { training: { answer: 'yes', rights: true, name: name.value.trim(), script: tag.value.trim() } });
    else if (v === 'no') record(p, 'no', { training: { answer: 'no' } });
    else RV._notNow = p.id;                              // closed: nothing given; not asked again in this visit
    return v;
  };

  RV.withdraw = async function (p) {
    const r = RV.consentRecord(p);
    if (!r || r.answer !== 'yes') return;
    const ids = sentIds(p);
    if (!await UI.confirm('Withdraw the consent given on ' + r.date.slice(0, 10) + '? Nothing more of this manuscript can then be contributed.'
      + (ids.length ? ' For the lines already sent (' + ids.length + ' package' + (ids.length > 1 ? 's' : '') + '), a withdrawal request on GitHub comes next: they are then deleted, and left out of every model trained afterwards; models already trained on them remain.' : ''),
    { title: 'Withdraw consent', ok: 'Withdraw', danger: true })) return;
    record(p, 'withdrawn', { training: Object.assign({}, r, { answer: 'withdrawn', withdrawn: new Date().toISOString() }) });
    rerenderMs();
    if (ids.length) await RV.requestWithdrawal(p);
  };

  // the withdrawal request of the lines sent, in the inbox they were sent to
  RV.requestWithdrawal = async function (p) {
    const r = RV.consentRecord(p) || {}, ids = sentIds(p);
    if (!ids.length) return false;
    const sent = p.consent.history.filter((h) => h.what === 'contributed' && h.inbox);
    const box = inboxOf(), inbox = sent.length ? sent[sent.length - 1].inbox : box.inbox;
    const url = RV.issueUrl(inbox, 'withdrawal', { title: 'Withdrawal: ' + (r.name || msName(p)), manuscript: r.name || msName(p), ids: ids.join('\n') });
    const v = await UI.modal({ title: 'Withdraw the lines sent', wide: true, className: 'recog-withdraw-dialog', body: U.el('div', null,
      U.el('p', null, 'The lines already sent from this manuscript, in ' + ids.length + ' package' + (ids.length > 1 ? 's' : '') + ' (' + ids.join(', ') + '), are withdrawn by a request in ' + inbox + ' on GitHub, filled in for you: submit it, and a bot deletes them, if they were sent from the same GitHub account (otherwise the maintainer does). They are then left out of every model trained afterwards; models already trained on them remain.'),
      U.el('p', { class: 'help' }, 'Without a GitHub account, write to ' + box.email + ' with these package ids.')),
    buttons: [{ label: 'Later', value: false, kind: 'ghost' }, { label: 'Open the withdrawal request on GitHub', value: true, kind: 'primary' }] });
    if (v) openUrl(url);
    return !!v;
  };

  /* ---------- the side's pixels ---------- */

  // rotation: the turn given by hand (the project's), drawn on top of the page's own (PdfView.turn)
  async function renderSide(page, scale, rotation, rect) {
    const turn = ME.PdfView.turn(page, rotation);
    const vp = page.getViewport({ scale, rotation: turn });
    const x0 = Math.round(rect[0] * vp.width), y0 = Math.round(rect[1] * vp.height);
    const w = Math.max(1, Math.round(rect[2] * vp.width)), h = Math.max(1, Math.round(rect[3] * vp.height));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale, rotation: turn, offsetX: -x0, offsetY: -y0 }) }).promise;
    const img = ctx.getImageData(0, 0, w, h);
    // let go at once of the canvas (Safari keeps a canvas's memory until it is emptied), and of what pdf.js decoded
    c.width = 0; c.height = 0;
    ME.PdfView.release(page);
    return { data: new Uint8Array(img.data.buffer), width: w, height: h, channels: 4, render: { scale, rotation, rect, vw: vp.width, vh: vp.height } };
  }

  /* Where the leaf is on the side's page, for reading: as the segmenter learned from sides, the leaf alone (a scanned
     page often has a library's header and footer and wide margins round it, and drawn whole at the training height its
     letters come out too small: measured on AKGM 0025383's own PDF, whose leaf takes 58 % of the page's height, the
     tripāṭha blocks of a side were found from the leaf as the local pipeline finds them, main 3, top 8, bottom 10, and
     from the whole page not at all, main 22, top 1, bottom 1). A leaf drawn by hand (Calibrate) is taken as it is;
     otherwise the leaf is found on the side's own page (one found on the first page at import may not fit the others);
     otherwise the whole side. */
  async function leafOf(p, e, page, rotation) {
    const reg = p && Model.regions(p, e);
    const drawn = reg && reg.leaf && reg.from !== 'recognition' && (reg.drawnOn || (reg.boxes && Object.keys(reg.boxes).length));
    if (drawn) return reg.leaf;
    const side = Model.defaultLeaf(e);
    return (ME.PdfView.leafOn && await ME.PdfView.leafOn(page, rotation, side)) || side;
  }

  // the side as the segmenter learned from sides: its leaf (leafOf), at the height of its training images
  RV.sidePixels = async function (e, targetH) {
    const PV = ME.PdfView;
    if (PV.ensureWorker) await PV.ensureWorker();
    if (!PV.doc) throw new Error('the PDF is not open');
    const page = await PV.doc.getPage(e.pdfPage);
    const rotation = PV.rotation || 0;
    const A = App();
    const rect = await leafOf(A && A.project, e, page, rotation);
    const vp1 = page.getViewport({ scale: 1, rotation: PV.turn(page, rotation) });
    const scale = Math.max(0.05, Math.min(8, targetH / (vp1.height * rect[3])));
    return renderSide(page, scale, rotation, rect);
  };

  /* ---------- the worker, kept while it is used ---------- */

  async function worker(m) {
    const w = RV._worker;
    if (w && w.pack === m.pack && w.date === m.date) { clearTimeout(w.idle); return w; }
    if (w) w.api.close();
    RV._worker = null;
    const bundle = await Pack().load(Pack().tagOf(m.manifest));
    const api = ME.RecogWorker.start(bundle);
    const entry = { api, pack: m.pack, date: m.date, P: bundle.P, lm: !!bundle.lm, spacer: !!bundle.spacer, gpu: !!bundle.gpu };
    try { await api.ready; } catch (err) { api.close(); throw err; }
    RV._worker = entry;
    return entry;
  }
  /* A worker running on WebGPU is kept for the page's life, never closed when idle or when reading is stopped: in
     WebKit (Safari), closing a worker does not give back the memory its WebGPU device held. Measured 24 November 2026
     with macOS's footprint: one worker kept, a side read again and again held 0.7-1.4 GB in the page and 1.4 GB in the
     GPU process, steady; a new worker for each side added 0.7 and 1.3 GB a side (6.4 and 7.9 GB after six), and Safari
     reloads a page that grows so. A worker on WebAssembly alone gives its memory back when closed (29 November 2026:
     +28 to +133 MB after reading, against +609 to +720 MB kept), so it is closed two minutes after it was last used
     (RV.IDLE); a new worker is started for a new pack or another way of running the models (RV.stop, from Settings). */
  RV.IDLE = 2 * 60 * 1000;
  function idle() {
    const w = RV._worker;
    if (!w || w.gpu) return;
    clearTimeout(w.idle);
    w.idle = setTimeout(() => { if (RV._worker === w && !RV.bg) RV.stop(); }, RV.IDLE);
  }
  RV.idle = idle;
  RV.stop = () => { if (RV._worker) { RV._worker.api.close(); RV._worker = null; } };

  /* ---------- placing what was read ---------- */

  // each letter's probability (w characters a letter: a digit in tenths, or two in per cent) for the text as placed:
  // spaces where the spacer put a space, which it only ever adds; null where the two do not match
  function alignLetters(text, letters, w = 1) {
    if (typeof letters !== 'string') return null;
    let out = '', j = 0;
    for (const ch of text.split('')) {
      if (/\s/.test(ch)) { out += ' '.repeat(w); continue; }
      if (j + w > letters.length) return null;
      out += letters.slice(j, j + w);
      j += w;
    }
    return j === letters.length ? out : null;
  }

  // the source of the lines read: a reading without the pack's language model is a source of its own
  function sourceFor(p, man, space, lm) {
    const model = SOFTWARE + ': segmenter ' + runOf(man, 'segmenter') + ', recogniser ' + runOf(man, 'recogniser') + (space ? ', word spacer ' + runOf(man, 'spacer') : '')
      + (man.lm && man.lm.components && !lm ? ', without its language model' : '');
    const s = (p.sources || []).find((x) => x.software === SOFTWARE && x.version === man.pack && x.model === model);
    return s || ME.HTR.addSource(p, { kind: 'htr', software: SOFTWARE, model, version: man.pack, date: new Date().toISOString().slice(0, 10), format: 'read in this browser', file: '' });
  }

  // -> {placed, skipped, lost}
  function place(p, e, res, src, render, space, smooth) {
    const boxes = Model.LAYOUTS[Model.pageLayout(p, e.label)].boxes;
    const regions = [], names = [];
    let lost = 0;
    if (Model.pageLayout(p, e.label) === 'columns') res = RV.columnsOf(res);
    for (const [box, rows] of Object.entries(res.boxes)) {
      if (!rows.length) continue;
      if (!boxes.includes(box)) { lost += rows.length; continue; }
      regions.push({ id: box, type: box, lines: rows.map((r) => { const text = space && typeof r.spaced === 'string' ? r.spaced : r.text; return { text, conf: r.conf, confs: alignLetters(text, r.letters), pcts: alignLetters(text, r.pcts, 2), raw: r.raw }; }) });
      names.push(box);
    }
    if (!regions.length) return { placed: 0, skipped: 0, lost, counts: 0 };
    const out = ME.HTR.place(p, { pages: [{ regions }] }, { labels: [e.label], boxes: names, src: src.id });
    const pg = p.pages[e.label];
    // the side's line counts become the rows found: each block in which the segmenter found rows gets as many lines,
    // never fewer than its last line with text, the empty lines after them dropped (a block with no rows found keeps
    // its count: more likely a block missed than an empty one). Kept as recognition's (linesFrom): a count no editor
    // gave does not vouch for the side when it is offered to train the segmenter (sideForSegmenter)
    let counts = 0;
    const type = Model.pageLayout(p, e.label);
    if (PLACE_LAYOUTS.includes(type)) {
      for (const box of boxes) {
        if (!(res.boxes[box] || []).length) continue;
        const arr = pg.boxes[box] || (pg.boxes[box] = []);
        let last = 0;
        arr.forEach((l, k) => { if (ME.TEI.hasContent(l)) last = k + 1; });
        const n = Math.max((res.boxes[box] || []).length, last, 1);
        if (arr.length > n) arr.length = n;
        if (Model.lineCount(p, e.label, box) !== n) counts++;
        pg.lines = Object.assign(pg.lines || {}, { [box]: n });
        pg.linesFrom = Object.assign(pg.linesFrom || {}, { [box]: n });
      }
    }
    regions.forEach((r, j) => {
      const box = names[j];
      res.boxes[box].forEach((row, i) => {
        const pr = pg.proposed && pg.proposed[box] && pg.proposed[box][i];
        // (a line found as a box keeps its band, `a`, which its outline does not give for a column, and `v` if a column)
        if (pr && pr.src === src.id && !pr.accepted && pr.text === U.escXml(r.lines[i].text)) pr.cut = Object.assign({ b: row.baseline, o: row.outline, r: Object.assign({ smooth }, render) }, row.band ? { a: row.band } : {}, row.vertical ? { v: true } : {});
      });
    });
    // the side's blocks from its rows, where no blocks were drawn on it (or they were found so before): each block the
    // rectangle round its rows' outlines, in the page's own fractions, so that the typing area and the line guide follow
    // the manuscript without calibrating; kept as recognition's (from), never taken for blocks an editor drew
    const reg = Model.regions(p, e);
    const drawn = reg && reg.boxes && Object.keys(reg.boxes).length && reg.from !== 'recognition';
    let blocks = false;
    if (!drawn && PLACE_LAYOUTS.includes(type) && render.vw && render.vh && !render.rotation) {
      const [rx, ry] = render.rect, found = {};
      for (const box of boxes) {
        const pts = (res.boxes[box] || []).flatMap((row) => row.outline || []);
        if (pts.length < 3) continue;
        const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
        const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys);
        found[box] = [rx + x0 / render.vw, ry + y0 / render.vh, (x1 - x0) / render.vw, (y1 - y0) / render.vh];
      }
      if (Object.keys(found).length) {
        pg.regions = { leaf: render.rect, boxes: found, from: 'recognition' };   // the leaf it was read from (leafOf)
        blocks = true;
      }
    }
    // the side's state: recognised by a program, not yet read (a side proofread already is left as it is)
    if (out.placed && !Model.proofOf(p, e.label)) Model.setLevel(p, e.label, 'ocr');
    return { placed: out.placed, skipped: out.skipped, lost, counts, blocks };
  }

  /* ---------- recognising ---------- */

  // the side's text taken away, before it is recognised again (a proofread side whose editor said to replace it)
  function clearSide(p, label) {
    const pg = Model.page(p, label);
    pg.boxes = {};
    delete pg.proposed; delete pg.lines; delete pg.linesFrom;
    Model.setLevel(p, label, 'ocr');
  }

  // sides proofread already are recognised again only with their editor's leave: -> {sides, replace} or null
  async function overwriteAsk(p, sides) {
    const high = sides.filter((e) => Model.proofOf(p, e.label) && Model.pageHasContent(p.pages[e.label]));
    if (!high.length) return { sides, replace: new Set() };
    const one = high.length === 1;
    const name = (e) => e.label + ' (' + ((Model.levelWords(p, e.label) || {}).short || '') + ')';
    const v = await UI.modal({ title: one ? 'A proofread folio side' : 'Proofread folio sides', className: 'recog-overwrite-dialog', body: U.el('div', null,
      U.el('p', null, one ? 'Folio side ' + name(high[0]) + ' has been proofread.' : high.length + ' of these folio sides have been proofread: ' + high.slice(0, 8).map(name).join(', ') + (high.length > 8 ? ' …' : '') + '.'),
      U.el('p', null, 'Recognising ' + (one ? 'it' : 'them') + ' again replaces ' + (one ? 'its' : 'their') + ' text with what the models read, and marks ' + (one ? 'it' : 'them') + ' “OCR: recognised, not yet read”. A backup of the project is kept first.')),
    buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }].concat(high.length < sides.length ? [{ label: 'Leave ' + (one ? 'it' : 'them') + ' as ' + (one ? 'it is' : 'they are'), value: 'skip' }] : [])
      .concat([{ label: 'Replace ' + (one ? 'its' : 'their') + ' text', value: 'replace', kind: 'danger' }]) });
    if (!v) return null;
    if (v === 'skip') return { sides: sides.filter((e) => !high.includes(e)), replace: new Set() };
    return { sides, replace: new Set(high.map((e) => e.label)) };
  }

  // the pack that reads this manuscript: its language and script's, else one of its script, else the Sanskrit pack
  // (which asks first: it would read the lines as Devanagari) -> the record, or null
  const packOf = async (p) => (await Pack().installedFor(tagOf(p) || Pack().TAG0)) || (await Pack().installed()) || (await Pack().installedAll())[0] || null;
  RV.packOf = packOf;

  // no pack yet: say where it comes from -> false
  async function needPack() {
    if ((await Pack().installedAll()).length) return true;
    const go = await UI.modal({ title: 'Recognise folio sides', body: U.el('p', null, 'There is no recognition pack in this browser yet. Settings › Recognition fetches one, once (it shows what each part takes; the language model and the word spacer may be left out), or reads one from a folder on disk.'),
      buttons: [{ label: 'Close', value: false, kind: 'ghost' }, { label: 'Settings…', value: true, kind: 'primary' }] });
    if (go) App().showSettings('recognition');
    return false;
  }

  async function busy() {
    if (!RV.bg) return false;
    if (!await UI.confirm('Folio sides are being recognised in the background (' + RV.bg.done + ' of ' + RV.bg.total + '). Stop that, and recognise from here?', { title: 'Recognition is running', ok: 'Stop it' })) return true;
    RV.bg.stopped = true;
    while (RV.bg) await new Promise((r) => setTimeout(r, 100));
    return false;
  }

  RV.recognise = async function () {
    const A = App(), p = A && A.project;
    if (!p || !A.entries.length) return;
    if (A.flush) A.flush();
    if (!await needPack()) return;
    if (!ME.PdfView.doc) { U.toast('The PDF is not open', 'warn'); return; }
    if (await busy()) return;
    const m = await packOf(p), man = m.manifest;
    // a pack reads one script: another script's manuscript would be read as if it were in it (a language of the same
    // script is read without asking: its letters are the script's, and only its language model is another's)
    const want = man.script, have = tagOf(p);
    if (want && have && want.split('-')[1] !== have.split('-')[1] && !await UI.confirm('This recognition pack reads ' + want + ' (language-script); this manuscript is marked ' + have + ' in its Manuscript tab. Its lines would be read as if they were in ' + want + '. Read it all the same?', { title: 'Another language or script', ok: 'Read all the same' })) return;
    const prefs = Pack().prefs(), e0 = A.entries[A.idx], left = A.entries.length - A.idx;
    const count = U.el('input', { type: 'number', min: '1', max: String(left), value: '1', 'aria-label': 'Folio sides', 'data-recog': 'count' });
    const hasSp = Pack().hasPart(m, 'spacer');
    const space = U.el('input', { type: 'checkbox', checked: hasSp && prefs.space !== false, disabled: !hasSp, 'data-recog': 'space' });
    const back = U.el('input', { type: 'checkbox', checked: true, 'data-recog': 'background' });
    const ok = await UI.modal({ title: 'Recognise folio sides', body: U.el('div', null,
      U.el('p', { class: 'help' }, 'Read in this browser with ' + man.pack + ' (segmenter ' + runOf(man, 'segmenter') + ', recogniser ' + runOf(man, 'recogniser') + '). The lines found go, as proposed lines, into the empty lines of each block, to be read and accepted; each side read is marked “OCR: recognised, not yet read”, and where no blocks were drawn on it, its blocks are taken from the rows found.'),
      U.el('label', { class: 'field small' }, U.el('span', null, 'Folio sides, from ' + e0.label), count),
      U.el('label', { class: 'field checkbox' }, back, U.el('span', null, 'After this side, the others in the background, while you work')),
      // (a pack without a spacer at all, as for a script written without spaces, does not offer one)
      man.models.spacer ? U.el('label', { class: 'field checkbox' }, space, U.el('span', null, hasSp ? 'Put in word spaces (a line that ends in a space ends its word)' : 'Put in word spaces (the word spacer is not installed in this browser: Settings › Recognition fetches it)')) : null),
    buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Recognise', value: true, kind: 'primary' }] });
    if (!ok) return;
    if (hasSp) Pack().savePrefs({ space: space.checked });
    const n = Math.max(1, Math.min(left, parseInt(count.value, 10) || 1));
    const sides = A.entries.slice(A.idx, A.idx + n).filter((e) => !e.orphan && e.pdfPage);
    return RV.recogniseSides(p, sides, { space: space.checked, background: back.checked });
  };

  /* Every folio side of the manuscript: this one now, the others after it and then those before it in the background.
     opts.ask false: the question was asked already (the offer after a manuscript is imported) */
  RV.recogniseWhole = async function (opts) {
    const A = App(), p = A && A.project;
    if (!p || !A.entries.length) return null;
    if (A.flush) A.flush();
    if (!await needPack()) return null;
    if (!ME.PdfView.doc) { U.toast('The PDF is not open', 'warn'); return null; }
    if (await busy()) return null;
    const all = A.entries.filter((e) => !e.orphan && e.pdfPage), at = Math.max(0, all.indexOf(A.entries[A.idx]));
    const sides = all.slice(at).concat(all.slice(0, at));
    const prefs = Pack().prefs(), pk = await packOf(A.project), hasSp = Pack().hasPart(pk, 'spacer');
    let space = hasSp && prefs.space !== false;
    if (!opts || opts.ask !== false) {
      const sp = U.el('input', { type: 'checkbox', checked: space, disabled: !hasSp, 'data-recog': 'space' });
      const ok = await UI.modal({ title: 'Recognise the whole manuscript', className: 'recog-whole-dialog', body: U.el('div', null,
        U.el('p', { class: 'help' }, 'All ' + sides.length + ' folio sides: this one now, the rest in the background while you work (the status bar shows how far it has got, and stops it). Their lines come in as proposed lines, only into empty lines; each side read is marked “OCR: recognised, not yet read”, and where no blocks were drawn on it, its blocks are taken from the rows found.'),
        pk && pk.manifest.models.spacer ? U.el('label', { class: 'field checkbox' }, sp, U.el('span', null, hasSp ? 'Put in word spaces' : 'Put in word spaces (the word spacer is not installed in this browser: Settings › Recognition fetches it)')) : null),
      buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Recognise all ' + sides.length, value: true, kind: 'primary' }] });
      if (!ok) return null;
      space = sp.checked;
      if (hasSp) Pack().savePrefs({ space });
    }
    return RV.recogniseSides(p, sides, { space, background: true });
  };

  // after a manuscript is imported: read it all now?
  RV.offerWhole = async function () {
    const A = App(), p = A && A.project;
    if (!p) return;
    const m = await packOf(p);
    const v = await UI.modal({ title: 'Read this manuscript?', className: 'recog-offer-dialog', body: U.el('div', null,
      U.el('p', null, m ? 'The recognition models in this browser can read every folio side of it: the first now, the rest in the background while you work. Their lines come in as proposed lines, to be read and accepted; each side read is marked “OCR: recognised, not yet read”, and its blocks are taken from the rows found, so that calibrating by hand is needed only where they are wrong.'
        : 'Manuscribe can read every folio side of it with recognition models that run in this browser, once they are fetched: Settings › Recognition (once; it shows the size of each part).'),
      U.el('p', { class: 'help' }, 'Or draw the leaf and the text blocks on the PDF yourself (Calibrate), and type.')),
    buttons: [{ label: 'Not now', value: null, kind: 'ghost' }, { label: 'Calibrate…', value: 'calibrate' },
      m ? { label: 'Recognise the whole manuscript', value: 'all', kind: 'primary' } : { label: 'Fetch the models…', value: 'settings', kind: 'primary' }] });
    if (v === 'calibrate') A.calibrate();
    else if (v === 'settings') A.showSettings('recognition');
    else if (v === 'all') await RV.recogniseWhole({ ask: false });
  };

  /* ---------- the manuscript's layout, from the sides of its two middle folios ---------- */

  /* Whether a manuscript is linear, a tripāṭha or a pañcapāṭha is told from the sides of the two folios in its middle
     (four sides; a manuscript is written alike through its middle, away from its covers and opening leaves): each is
     segmented, and the block finder, not told the layout (RecogRows.untold), names the blocks its lines fall
     into. On one side alone that is too often wrong to go by (on manuscript_ocr's 57 row fixtures it found a top and a
     bottom block on 10 of 19 tripāṭha sides, and on 6 of 30 linear ones); a manuscript's vote is not. Measured on 30
     random sides of each of 22 manuscripts (24 November 2026): a top and a bottom block of two rows or more were found
     on 63-90 % of the sides of the three tripāṭha manuscripts, on 0-33 % of 17 linear ones (and on 80 % of one listed
     linear whose leaves are written as a tripāṭha); a vote of 12 random sides at one half called the tripāṭha ones so
     95-100 % of the time and the linear ones 0-12 %; with a side column of three rows or more as well, the one
     pañcapāṭha manuscript pañcapāṭha 99 %, the others 0-7 %. Four sides vote less surely than twelve (at those rates,
     a vote of four, two at least, calls a tripāṭha one so about 85 % of the time or more, a linear one with a top and
     bottom block on a third of its sides about 40 %), but the owner chose the middle folios (29 November 2026), and
     their sides are the same leaves of one hand. So it is offered, never put in place unasked: the layout makes the
     blocks the text is kept in. A layout chosen as tripāṭha or pañcapāṭha is questioned only when its blocks are found
     on under a quarter of the sides (unlike). */
  RV.SURVEY = { sides: 4, min: 4, share: 0.5, unlike: 0.25 };
  const SURVEYED = ['linear', 'tripatha', 'pancapatha'];
  const SHORT = { linear: 'linear', tripatha: 'a tripāṭha', pancapatha: 'a pañcapāṭha' };

  // the blocks found on each side looked at ([{box: rows}]) -> {sides, text, tri, pan, layout}: text, the sides with
  // three rows or more; tri, those with a top and a bottom block of two rows or more; pan, those with a side column of
  // three rows or more as well; layout what most of them are (null: too few sides with text to tell)
  RV.layoutVerdict = function (found) {
    const rowsOf = (b) => Object.values(b).reduce((a, n) => a + n, 0);
    const text = found.filter((b) => rowsOf(b) >= 3);
    const tri = text.filter((b) => (b.top || 0) >= 2 && (b.bottom || 0) >= 2);
    const pan = tri.filter((b) => (b.left || 0) >= 3 || (b.right || 0) >= 3);
    const n = text.length, v = { sides: found.length, text: n, tri: tri.length, pan: pan.length, layout: null };
    if (!n || n < Math.min(RV.SURVEY.min, found.length)) return v;
    v.layout = pan.length / n >= RV.SURVEY.share ? 'pancapatha' : tri.length / n >= RV.SURVEY.share ? 'tripatha' : 'linear';
    return v;
  };

  // the layout to offer in place of the one chosen, or null
  RV.layoutSuggestion = function (chosen, v) {
    if (!v || !v.layout || !SURVEYED.includes(chosen) || v.layout === chosen) return null;
    if (chosen === 'linear') return v.layout;
    const share = (k) => v[k] / v.text;
    if (chosen === 'tripatha') return v.layout === 'pancapatha' ? 'pancapatha' : share('tri') < RV.SURVEY.unlike ? 'linear' : null;
    if (share('pan') >= RV.SURVEY.unlike) return null;                       // chosen pañcapāṭha, and found so on enough
    return v.layout === 'tripatha' || share('tri') < RV.SURVEY.unlike ? v.layout : null;
  };

  // the sides to look at: k of them in the middle of the manuscript, from a recto where the sides are numbered so,
  // the sides of its two middle folios (k 4); all of them in a manuscript with no more
  function surveySides(p, entries, k) {
    const c = entries.filter((e) => !e.orphan && e.pdfPage);
    if (c.length <= k) return c.slice();
    let from = Math.floor((c.length - k) / 2);
    if (/v$/.test(c[from].label) && from + 1 + k <= c.length) from++;
    return c.slice(from, from + k);
  }
  RV.surveySides = surveySides;

  // the sides looked at (segmented, their blocks found, nothing read) -> the verdict, with the sides; null if stopped
  RV.surveyLayout = async function (p) {
    const A = App(), m = await packOf(p), man = m.manifest;
    const sides = surveySides(p, A.entries, RV.SURVEY.sides);
    if (sides.length < Math.max(1, RV.SURVEY.min)) return null;
    const say = U.el('p', { class: 'help', 'data-recog': 'survey-status' }, 'Starting the models…');
    const bar = U.el('progress', { max: 1, value: 0 });
    let close = null, finished = false, stopped = false;
    UI.modal({ title: 'How is this manuscript laid out?', className: 'recog-survey-dialog', body: U.el('div', null,
      U.el('p', null, 'Before it is read, ' + sides.length + ' of its folio sides, those of the folios in its middle, are looked at to see whether it is written line after line, or as a main text with a commentary round it.'), say, bar),
    buttons: [{ label: 'Skip', value: 'skip', kind: 'ghost' }], onOpen: (d, c) => { close = c; } })
      .then(() => { if (!finished) stopped = true; });
    const found = [];
    try {
      const w = await worker(m);
      const targetH = (man.page_height && man.page_height.median) || 700;
      for (let k = 0; k < sides.length && !stopped; k++) {
        say.textContent = 'Folio side ' + sides[k].label + ' (' + (k + 1) + ' of ' + sides.length + ')';
        const px = await RV.sidePixels(sides[k], targetH);
        const res = await w.api.read(px, 'linear', { untold: true });
        found.push(res.untold || {});
        bar.value = (k + 1) / sides.length;
      }
    } catch (err) {
      stopped = true;
      U.toast('The layout could not be looked at: ' + (err.message || err), 'warn', 6000);
    }
    finished = true;
    if (close) close('done');
    if (stopped) return null;
    return Object.assign(RV.layoutVerdict(found), { at: new Date().toISOString(), pack: m.pack, looked: sides.map((e) => e.label), found });
  };

  /* Before a manuscript is first read, with nothing typed in it yet (or when asked, force): its layout looked at, and
     another offered where it looks otherwise than chosen. Once a manuscript: the answer is kept (p.layoutSurvey). */
  RV.checkLayout = async function (p, opts) {
    opts = opts || {};
    const A = App();
    if (!opts.force && (p.layoutSurvey || Object.values(p.pages || {}).some((pg) => Model.pageHasContent(pg)))) return;
    const chosen = p.layout.type;
    if (!SURVEYED.includes(chosen)) { if (opts.force) U.toast('Only a linear, tripāṭha or pañcapāṭha layout can be told from the sides', 'warn'); return; }
    // a pack whose segmenter finds lines as boxes (an outside detector) finds no blocks to tell the layout by
    const m = await packOf(p), sk = m && m.manifest.models.segmenter.kind, so = m && m.manifest.models.segmenter.order;
    if ((sk && sk !== 'manuscribe') || (so && so !== 'rows')) { if (opts.force) U.toast('The recognition pack for this manuscript finds its lines one by one, not in blocks: its layout cannot be told from the sides', 'warn', 6000); return; }
    const v = await RV.surveyLayout(p);
    if (!v) return;
    p.layoutSurvey = { at: v.at, pack: v.pack, looked: v.looked, sides: v.sides, text: v.text, tri: v.tri, pan: v.pan, layout: v.layout, chosen };
    const want = RV.layoutSuggestion(chosen, v), L = Model.LAYOUTS;
    const counted = v.text + ' folio side' + (v.text === 1 ? '' : 's') + ' with text';
    if (!want) {
      p.layoutSurvey.answer = 'agrees';
      A.changed();
      if (opts.force) U.toast(v.layout ? 'It looks ' + SHORT[v.layout] + ' (' + (v.layout === 'linear' ? v.tri : v[v.layout === 'tripatha' ? 'tri' : 'pan']) + ' of ' + counted + ' in blocks); the layout is left as ' + L[chosen].label + '.' : 'Too few folio sides with text were found to tell (' + counted + ').', 'ok', 7000);
      return;
    }
    const what = want === 'linear'
      ? 'Only ' + v.tri + ' of the ' + counted + ' looked at had a block above and a block below the main text: it looks written line after line.'
      : (want === 'pancapatha' ? v.pan : v.tri) + ' of the ' + counted + ' looked at had a main text with a commentary ' + (want === 'pancapatha' ? 'above, below and beside it' : 'above and below it') + '.';
    const ans = await UI.modal({ title: 'This manuscript looks ' + SHORT[want], className: 'recog-layout-dialog', body: U.el('div', null,
      U.el('p', { 'data-recog': 'layout-why' }, what),
      U.el('p', null, 'Read it as ' + L[want].label + ', or keep ' + L[chosen].label + '? Each folio side’s lines go into the blocks of the layout it is read with. The layout can be changed later in the Manuscript tab.')),
    buttons: [{ label: 'Keep ' + L[chosen].label, value: 'keep', kind: 'ghost' }, { label: 'Use ' + L[want].label, value: 'use', kind: 'primary' }] });
    p.layoutSurvey.suggested = want;
    p.layoutSurvey.answer = ans === 'use' ? 'used' : 'kept';
    if (ans === 'use') {
      if (A.setLayout) await A.setLayout(want, 'default'); else p.layout.type = want;
      const sel = document.getElementById('sel-layout');
      if (sel) sel.value = p.layout.type;
    }
    A.changed();
  };

  // these sides: the first now, the rest now too or in the background; proofread ones only with leave. A manuscript
  // not yet read has its layout looked at first (RV.checkLayout; opts.noSurvey: not)
  RV.recogniseSides = async function (p, sides, opts) {
    if (!(opts && opts.noSurvey)) await RV.checkLayout(p);
    const ask = await overwriteAsk(p, sides);
    if (!ask || !ask.sides.length) return null;
    const o = Object.assign({}, opts, { replace: ask.replace });
    const rest = opts.background ? ask.sides.slice(1) : [];
    const tot = await RV.run(p, opts.background ? ask.sides.slice(0, 1) : ask.sides, Object.assign({}, o, { noAsk: rest.length > 0 }));
    if (rest.length && !tot.stopped && !tot.error) {
      RV.background(p, rest, o);
      if (tot.placed) await maybeAsk(p);
    }
    return tot;
  };

  // the manuscript's own question about training, for a user who asked to be asked, once
  async function maybeAsk(p) {
    if (Pack().prefs().askTraining && RV.CONSENT.approved && !RV.consentRecord(p) && RV._notNow !== p.id) await RV.askConsent(p);
  }

  /* ---------- the others in the background ---------- */

  RV.bg = null;
  function bgStatus() {
    let el = document.getElementById('recog-bg');
    if (!el) {
      el = U.el('span', { id: 'recog-bg', class: 'recog-bg', hidden: true });
      const host = document.querySelector('#statusbar .status-right');
      if (host) host.prepend(el); else document.body.append(el);
    }
    return el;
  }

  /* Read these sides one after another while the editor is used: each placed as it is read (the side open in the
     editor written to the project first and shown again after), saved, and counted in the status bar, which stops it.
     A side proofread already is left as it is unless its editor said to replace it; a change of project or of PDF stops
     it. -> {total, done, placed, skipped, stopped, error} */
  RV.background = async function (p, sides, opts) {
    const A = App(), m = await packOf(p);
    if (!m || !sides.length || RV.bg) return null;
    const man = m.manifest, doc = ME.PdfView.doc;
    const bg = RV.bg = { p, total: sides.length, done: 0, placed: 0, skipped: [], stopped: false, error: null };
    const el = bgStatus();
    const show = () => {
      el.innerHTML = '';
      el.append('Recognising: ' + bg.done + ' of ' + bg.total + ' folio sides ', U.el('button', { class: 'sbtn', 'data-action': 'recognise-stop', title: 'Stop recognising; what was read stays', onclick: () => { bg.stopped = true; } }, 'Stop'));
      el.hidden = false;
    };
    show();
    try {
      const w = await worker(m);
      opts = Object.assign({}, opts, { space: opts.space && w.spacer });
      const src = sourceFor(p, man, opts.space, w.lm);
      const targetH = (man.page_height && man.page_height.median) || 700;
      for (const e of sides) {
        if (bg.stopped || A.project !== p || ME.PdfView.doc !== doc) { bg.stopped = true; break; }
        if (Model.proofOf(p, e.label) && Model.pageHasContent(p.pages[e.label]) && !(opts.replace && opts.replace.has(e.label))) { bg.skipped.push(e.label); bg.done++; show(); continue; }
        const px = await RV.sidePixels(e, targetH);
        const res = await w.api.read(px, Model.pageLayout(p, e.label), { space: opts.space });
        if (bg.stopped || A.project !== p) { bg.stopped = true; break; }
        const cur = A.entries[A.idx] && A.entries[A.idx].label === e.label;
        if (cur && A.flush) A.flush();
        if (opts.replace && opts.replace.has(e.label)) clearSide(p, e.label);
        const r = place(p, e, res, src, px.render, opts.space, w.P.cutter.smooth);
        bg.placed += r.placed;
        bg.done++;
        // saved once a minute while the sides are read (App.changedLater), and at the end
        A.changedLater();
        if (cur && A.rerender) A.rerender();
        show();
      }
    } catch (err) {
      bg.error = err.message || String(err);
    }
    RV.bg = null;
    el.hidden = true;
    idle();
    // what was read, saved now (another project opened meanwhile saved this one as it was left: App.open)
    if (A.project === p) { await A.save(); rerenderMs(); if (A.refreshSidebar) A.refreshSidebar(); }
    U.toast((bg.error ? 'Recognition in the background stopped: ' + bg.error + '. ' : bg.stopped ? 'Recognition in the background stopped. ' : 'Recognition in the background finished: ')
      + bg.placed + ' line(s) proposed on ' + bg.done + ' of ' + bg.total + ' folio sides' + (bg.skipped.length ? '; ' + bg.skipped.length + ' proofread side(s) left as they were' : ''), bg.error ? 'err' : 'ok', 8000);
    RV.lastBackground = bg;
    return bg;
  };

  // read these sides and propose their lines -> {placed, skipped, lost, sides, stopped, error}
  RV.run = async function (p, sides, opts) {
    const A = App(), m = await packOf(p), man = m.manifest;
    const say = U.el('p', { class: 'help', 'data-recog': 'status' }, 'Starting the models…');
    const bar = U.el('progress', { max: 1, value: 0 });
    let close = null, finished = false, stopped = false;
    UI.modal({ title: 'Recognition', body: U.el('div', null, say, bar), buttons: [{ label: 'Stop', value: 'stop', kind: 'ghost' }], onOpen: (d, c) => { close = c; } })
      .then(() => { if (!finished) stopped = true; });          // the side being read is finished, and left unplaced
    const tot = { placed: 0, skipped: 0, lost: 0, counts: 0, sides: 0, stopped: false, error: null, times: [] };
    try {
      const w = await worker(m);
      opts = Object.assign({}, opts, { space: opts.space && w.spacer });
      const src = sourceFor(p, man, opts.space, w.lm);
      await ME.Store.backupNow(p);
      const targetH = (man.page_height && man.page_height.median) || 700;
      for (let k = 0; k < sides.length && !stopped; k++) {
        const e = sides[k], of = sides.length > 1 ? ' (' + (k + 1) + ' of ' + sides.length + ')' : '';
        say.textContent = 'Folio side ' + e.label + of + ': rendering';
        const px = await RV.sidePixels(e, targetH);
        const res = await w.api.read(px, Model.pageLayout(p, e.label), { space: opts.space }, (pr) => {
          say.textContent = 'Folio side ' + e.label + of + ': ' + ({ segment: 'finding the lines', read: 'reading line ' + (pr.k + 1) + ' of ' + pr.n, space: 'putting in word spaces', done: 'done' }[pr.stage] || pr.stage);
          bar.value = (k + (pr.stage === 'read' ? 0.2 + 0.7 * pr.k / Math.max(1, pr.n) : pr.stage === 'segment' ? 0.05 : 0.95)) / sides.length;
        });
        if (stopped) break;
        if (opts.replace && opts.replace.has(e.label)) clearSide(p, e.label);
        const r = place(p, e, res, src, px.render, opts.space, w.P.cutter.smooth);
        tot.placed += r.placed; tot.skipped += r.skipped; tot.lost += r.lost; tot.counts += r.counts; tot.sides++;
        tot.times.push(Object.assign({ label: e.label, backends: res.backends }, res.times));
        A.changedLater();
      }
    } catch (err) {
      tot.error = err.message || String(err);
    }
    finished = true;
    tot.stopped = stopped;
    if (close) close('done');
    idle();
    // the sides read, saved now that the reading is done (each marked as changed as it was placed: changedLater)
    await A.save();
    if (A.rerender) A.rerender();
    rerenderMs();
    RV.last = tot;
    if (tot.error && !stopped) U.toast('Recognition stopped: ' + tot.error, 'err', 8000);
    else U.toast((stopped ? 'Stopped. ' : '') + tot.placed + ' line(s) proposed on ' + tot.sides + ' folio side(s)' + (tot.counts ? '; ' + tot.counts + ' block(s) given the number of lines found in them' : '') + (tot.skipped ? '; ' + tot.skipped + ' left out where you had typed already' : '') + (tot.lost ? '; ' + tot.lost + ' in blocks this layout does not have' : ''), 'ok', 6000);
    // the manuscript's own question, for a user who asked to be asked (after the background reading has started, when
    // there is one: it waits for no answer)
    if (!stopped && tot.placed && !opts.noAsk) await maybeAsk(p);
    return tot;
  };

  /* ---------- the corrected lines and their contribution ---------- */

  // lines read here, accepted, with where they were cut from: [{label, box, i, text, proposed, conf, cut, src}]
  RV.corrected = function (p) {
    const ours = new Map((p.sources || []).filter((s) => s.software === SOFTWARE).map((s) => [s.id, s]));
    const out = [];
    for (const e of App().entries) {
      const pg = p.pages[e.label];
      if (!pg || !pg.proposed) continue;
      for (const [box, lines] of Object.entries(pg.proposed)) {
        for (const [i, pr] of Object.entries(lines)) {
          if (!pr.accepted || !pr.cut || !ours.has(pr.src)) continue;
          const now = (pg.boxes && pg.boxes[box] && pg.boxes[box][i]) || '';
          const text = ME.TEI.plainText(now).replace(/\s+$/, ' ').replace(/^\s+/, '');
          if (!text.trim()) continue;
          out.push({ label: e.label, entry: e, box, i: +i, text, proposed: ME.TEI.plainText(pr.text), conf: pr.conf, cut: pr.cut, src: ours.get(pr.src) });
        }
      }
    }
    return out;
  };

  const pngOf = (crop) => new Promise((resolve) => {
    const c = document.createElement('canvas');
    c.width = crop.width; c.height = crop.height;
    const rgba = new Uint8ClampedArray(crop.width * crop.height * 4);
    for (let i = 0, j = 0; i < crop.width * crop.height; i++, j += crop.channels) {
      rgba[i * 4] = crop.data[j]; rgba[i * 4 + 1] = crop.data[j + (crop.channels > 2 ? 1 : 0)]; rgba[i * 4 + 2] = crop.data[j + (crop.channels > 2 ? 2 : 0)]; rgba[i * 4 + 3] = 255;
    }
    c.getContext('2d').putImageData(new ImageData(rgba, crop.width, crop.height), 0, 0);
    c.toBlob(async (b) => { c.width = 0; c.height = 0; resolve(new Uint8Array(await b.arrayBuffer())); }, 'image/png');
  });

  const wording = () => ({ version: RV.CONSENT.version, date: RV.CONSENT.date, approved: RV.CONSENT.approved, title: RV.CONSENT.title, paragraphs: RV.CONSENT.paragraphs, question: RV.CONSENT.question, rights: RV.CONSENT.rights, sides: RV.CONSENT.sides });
  // whether a consent record gives whole folio sides (wording 2 on), not lines only
  RV.givesSides = (rec) => !!rec && rec.answer === 'yes' && RV.CONSENT.sides.includes(rec.wording);
  // the manuscript's language and script (a tag as sa-Deva): as its editor stated them with the consent, else as its
  // Manuscript tab gives them; the training of one language or script never takes another's
  RV.scriptOf = (p, rec) => (rec && RV.TAG.test(rec.script || '') && rec.script) || tagOf(p) || '';
  const fileSafe = (label) => String(label).replace(/[^\p{L}\p{N}._-]+/gu, '_');

  // the lines' images cut again from the PDF, each side rendered once -> [{l, base, png}]
  async function cropLines(lines) {
    const out = [], byRender = new Map();
    for (const l of lines) {
      const k = l.label + '|' + JSON.stringify([l.cut.r.scale, l.cut.r.rotation, l.cut.r.rect]);
      if (!byRender.has(k)) byRender.set(k, []);
      byRender.get(k).push(l);
    }
    for (const group of byRender.values()) {
      const l0 = group[0];
      const page = await ME.PdfView.doc.getPage(l0.entry.pdfPage);
      const px = await renderSide(page, l0.cut.r.scale, l0.cut.r.rotation, l0.cut.r.rect);
      for (const l of group) {
        const crop = ME.RecogRead.cut(px.data, px.width, px.height, 4, l.cut.b, l.cut.o, { cutter: { smooth: l.cut.r.smooth } }, l.cut.a);
        out.push({ l, base: 'lines/' + fileSafe(l.label) + '_' + l.box + '_' + String(l.i + 1).padStart(2, '0'), png: await pngOf(crop) });
      }
    }
    return out;
  }

  /* A folio side that can teach the segmenter, which finds the lines on a page: of a layout in blocks (linear,
     tripāṭha, pañcapāṭha), its blocks drawn on it (Calibrate: a rectangle for each, on this side, not drawn on another
     and applied to the whole manuscript, which only roughly fits the others), and each block holding exactly as many
     lines of text as it was given, its first lines and none after -> {layout, boxes: {box: {region, lines}}}, or
     {why} where it cannot. The segmenter's own lines on the side are then held to these counts before it learns from
     them (manuscript_ocr's msocr/sidequality.py). */
  RV.sideForSegmenter = function (p, e) {
    const type = Model.pageLayout(p, e.label);
    if (!READ_LAYOUTS.includes(type)) return { why: 'its layout is not one the segmenter learns' };
    const reg = Model.regions(p, e);
    if (!reg || !reg.boxes) return { why: 'its blocks are not drawn (Calibrate)' };
    const pg = p.pages[e.label] || {};
    if (reg.from === 'recognition') return { why: 'its blocks were found by recognition, not drawn by you (Calibrate this side to give it)' };
    if (!pg.regions && reg.drawnOn !== e.label) return { why: 'its blocks were drawn on another folio side and applied to all (Calibrate this side to give it)' };
    const boxes = {};
    for (const b of Model.LAYOUTS[type].boxes) {
      const name = (Model.BOX_LABEL && Model.BOX_LABEL[b]) || b;
      if (!reg.boxes[b]) return { why: 'block ' + name + ' is not drawn' };
      const n = (pg.lines && pg.lines[b]) || (p.layout.lines && p.layout.lines[b]);
      if (!n) return { why: 'block ' + name + ' has no line count' };
      if (pg.linesFrom && pg.linesFrom[b] === n) return { why: 'the line count of block ' + name + ' is the one recognition found, not one you gave (set it, or calibrate this side, to give it)' };
      const arr = (pg.boxes && pg.boxes[b]) || [];
      const filled = arr.filter((l) => ME.TEI.hasContent(l)).length;
      const first = arr.slice(0, n).filter((l) => ME.TEI.hasContent(l)).length;
      if (filled !== n || first !== n) return { why: 'block ' + name + ' has ' + filled + ' line(s) of text, not ' + n };
      boxes[b] = { region: reg.boxes[b], lines: n };
    }
    // the layout as the segmenter's own code names it (manuscript_ocr: 'panchapatha')
    return { layout: ME.RecogPage.layoutOf(type), boxes };
  };

  const jpegOf = (px) => new Promise((resolve) => {
    const c = document.createElement('canvas');
    c.width = px.width; c.height = px.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.data.buffer, px.data.byteOffset, px.width * px.height * 4), px.width, px.height), 0, 0);
    c.toBlob(async (b) => { c.width = 0; c.height = 0; resolve(new Uint8Array(await b.arrayBuffer())); }, 'image/jpeg', 0.92);
  });

  // the side drawn as the segmenter learned from sides (at the pack's page height), a JPEG, with its blocks, and the
  // lines Manuscribe found on it where it read it at this very rendering, all in the image's own pixels
  async function sideImage(p, e, side, H) {
    const px = await RV.sidePixels(e, H);
    const [rx, ry, rw, rh] = px.render.rect;
    const r1 = (v) => Math.round(v * 10) / 10;
    const toPx = (r) => [r1((r[0] - rx) / rw * px.width), r1((r[1] - ry) / rh * px.height), r1(r[2] / rw * px.width), r1(r[3] / rh * px.height)];
    const boxes = {};
    for (const [b, x] of Object.entries(side.boxes)) boxes[b] = { rect: toPx(x.region), lines: x.lines };
    const found = {}, here = JSON.stringify([px.render.scale, px.render.rotation, px.render.rect]);
    for (const [b, ls] of Object.entries((p.pages[e.label] || {}).proposed || {})) {
      for (const [i, pr] of Object.entries(ls)) {
        if (pr.cut && JSON.stringify([pr.cut.r.scale, pr.cut.r.rotation, pr.cut.r.rect]) === here) (found[b] = found[b] || []).push({ line: +i + 1, baseline: pr.cut.b, outline: pr.cut.o });
      }
    }
    return { jpg: await jpegOf(px), about: { folio: e.label, layout: side.layout, width: px.width, height: px.height, render: px.render, drawn: 'here', boxes, found } };
  }

  // the package, unsealed: contribution.json (version 2), lines/ and sides/ -> Blob
  function linesPackage(p, crops, made, part, sides) {
    const rec = RV.consentRecord(p), files = [], list = [], sl = [];
    for (const { l, base, png } of crops) {
      files.push({ name: base + '.png', data: png }, { name: base + '.txt', data: l.text.trim() + '\n' });
      list.push({ image: base + '.png', text: l.text.trim(), proposed: l.proposed, folio: l.label, block: l.box, line: l.i + 1, conf: l.conf, model: l.src.version + ' (' + l.src.model + ')' });
    }
    for (const sd of sides || []) {
      const base = 'sides/' + fileSafe(sd.about.folio);
      files.push({ name: base + '.jpg', data: sd.jpg }, { name: base + '.json', data: JSON.stringify(sd.about) });
      sl.push({ image: base + '.jpg', geometry: base + '.json', folio: sd.about.folio, layout: sd.about.layout, lines: Object.fromEntries(Object.entries(sd.about.boxes).map(([b, x]) => [b, x.lines])) });
    }
    const about = { format: 'manuscribe-contribution', version: 2, made, manuscribe: ME.VERSION, part, manuscript: { name: rec.name, script: RV.scriptOf(p, rec) }, consent: rec, wording: wording(), lines: list, sides: sl };
    files.unshift({ name: 'contribution.json', data: JSON.stringify(about, null, 1) });
    return ME.Zip.write(files);
  }

  // the package of a manuscript's corrected lines, unsealed, for the folio sides chosen -> {name, blob, lines}
  RV.contributionPackage = async function (p, lines) {
    const made = new Date().toISOString(), rec = RV.consentRecord(p);
    const safe = (rec.name || 'manuscript').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60);
    return { name: 'contribution ' + safe + ' ' + made.slice(0, 10) + '.zip', blob: await linesPackage(p, await cropLines(lines), made, [1, 1], []), lines: lines.length };
  };

  /* Sealed for the maintainer: the lines' package in AES-256-GCM under a key of its own, that key wrapped by RSA-OAEP
     (SHA-256) to the public key of the models' site (contribute.json: {id: the first 16 hex digits of the SHA-256 of
     its SPKI, spki: base64}); manuscript_ocr's msocr.seal and the inbox's tools/inbox.py open it. -> {seal, sealed} */
  const SEAL = 'RSA-OAEP-256+A256GCM';
  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  const b64 = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(t); };
  RV.seal = async function (bytes, key) {
    const spki = Uint8Array.from(atob(key.spki), (c) => c.charCodeAt(0));
    const id = hex(await crypto.subtle.digest('SHA-256', spki)).slice(0, 16);
    if (key.id !== id) throw new Error('the key published for contributions is not the one its id names');
    if (key.alg && key.alg !== SEAL) throw new Error('the key published for contributions is for ' + key.alg + ', which this Manuscribe does not make');
    const pub = await crypto.subtle.importKey('spki', spki, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, bytes));
    const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, await crypto.subtle.exportKey('raw', aes)));
    return { seal: { alg: SEAL, key: id, wrapped: b64(wrapped), iv: b64(iv), file: 'sealed.bin', bytes: sealed.length, sha256: hex(await crypto.subtle.digest('SHA-256', sealed)) }, sealed };
  };

  // GitHub takes attachments of up to 25 MB: the lines go in parts of at most this many bytes of images
  RV.LIMIT = 20e6;

  /* The sealed packages of these lines, for the inbox and key cfg names (contribute.json) -> [{id, name, blob, count}]:
     each a zip of contribution.json (version 2, in the clear: its id, the manuscript's name for the model cards, the
     number of lines, the part, the consent record and its wording, the seal) and sealed.bin (the lines' package). Its
     id is c<date>-<the first 12 hex digits of the SHA-256 of sealed.bin>. */
  RV.sealedPackages = async function (p, lines, cfg, limit = RV.LIMIT, sides = []) {
    const rec = RV.consentRecord(p), crops = await cropLines(lines);
    const items = crops.map((c) => ({ c, n: c.png.length + 3 * c.l.text.length + 400 })).concat(sides.map((sd) => ({ sd, n: sd.jpg.length + 4000 })));
    const groups = [[]];
    let size = 0;
    for (const it of items) {
      if (groups[groups.length - 1].length && size + it.n > limit) { groups.push([]); size = 0; }
      groups[groups.length - 1].push(it);
      size += it.n;
    }
    const out = [];
    for (let k = 0; k < groups.length; k++) {
      const made = new Date().toISOString(), part = [k + 1, groups.length];
      const gl = groups[k].filter((x) => x.c).map((x) => x.c), gs = groups[k].filter((x) => x.sd).map((x) => x.sd);
      const inner = await linesPackage(p, gl, made, part, gs);
      const { seal, sealed } = await RV.seal(new Uint8Array(await inner.arrayBuffer()), cfg.key);
      const id = 'c' + made.slice(0, 10).replace(/-/g, '') + '-' + seal.sha256.slice(0, 12);
      const about = { format: 'manuscribe-contribution', version: 2, sealed: true, id, made, manuscribe: ME.VERSION, inbox: cfg.inbox,
        manuscript: { name: rec.name, script: RV.scriptOf(p, rec) }, count: gl.length, sides: gs.length, part, consent: rec, wording: wording(), seal };
      const blob = await ME.Zip.write([{ name: 'contribution.json', data: JSON.stringify(about, null, 1) }, { name: 'sealed.bin', data: sealed }]);
      out.push({ id, name: 'manuscribe-contribution-' + id + '.zip', blob, count: gl.length, sides: gs.length });
    }
    return out;
  };

  RV.contribute = async function (p) {
    const rec = RV.consentRecord(p);
    if (!RV.CONSENT.approved) { U.toast(DRAFT_NOTE, 'warn', 7000); return null; }
    if (!rec || rec.answer !== 'yes') { U.toast('This manuscript’s corrected lines may be contributed only once you have said yes (Manuscript tab)', 'warn', 6000); return null; }
    if (!ME.PdfView.doc) { U.toast('The PDF is not open', 'warn'); return null; }
    // what was sent before is not sent again
    const hist = ((p.consent && p.consent.history) || []).filter((h) => h.what === 'contributed');
    const sentLines = new Set(hist.flatMap((h) => h.sent || [])), sentSides = new Set(hist.flatMap((h) => h.sentSides || []));
    const lineKey = (l) => l.label + '|' + l.box + '|' + l.i;
    const lines = RV.corrected(p).filter((l) => !sentLines.has(lineKey(l))), withSides = RV.givesSides(rec);
    const sideOf = new Map(App().entries.filter((e) => !e.orphan && e.pdfPage).map((e) => [e.label, { e, s: RV.sideForSegmenter(p, e) }]));
    const okSides = withSides ? [...sideOf.values()].filter((x) => !x.s.why && !sentSides.has(x.e.label)) : [];
    if (!lines.length && !okSides.length) {
      U.toast('Nothing new to contribute: lines read here and accepted after correcting them (' + ME.Commands.keyLabel('Y') + '), or, '
        + (withSides ? 'folio sides whose drawn blocks each hold as many lines of text as you gave them' : 'with the consent asked again, folio sides'), 'info', 7000);
      return null;
    }
    const order = App().entries.map((e) => e.label);
    const folios = order.filter((f) => lines.some((l) => l.label === f) || okSides.some((x) => x.e.label === f));
    const boxes = folios.map((f) => U.el('input', { type: 'checkbox', checked: true, 'aria-label': 'Folio side ' + f, 'data-folio': f }));
    const sideCell = (f) => { const x = sideOf.get(f); return !withSides ? '—' : x && !x.s.why ? 'the whole side' : (x ? x.s.why : '—'); };
    const ok = await UI.modal({ title: 'Contribute corrected lines and folio sides', wide: true, className: 'recog-contribute-dialog', body: U.el('div', null,
      U.el('p', { class: 'help' }, 'A file (zip) with the image and corrected text of each line below, the text the model first proposed, '
        + (withSides ? 'the image of each whole folio side marked below with the blocks you drew and their line counts, ' : '')
        + 'the manuscript’s language and script (' + (RV.scriptOf(p, rec) || 'not stated') + ') and its consent record; nothing else. All of it is sealed, so that only the maintainer of the models can open it. It is saved to your computer; you then attach it to a GitHub issue that Manuscribe opens for you, filled in. Leave out any folio side you wish.'),
      withSides ? null : U.el('p', { class: 'help', 'data-recog': 'sides-need-consent' }, 'Your consent was given on wording ' + rec.wording + ', which gives corrected lines only. To give whole folio sides as well (they teach the segmenter), answer the question again in the Manuscript tab.'),
      U.el('table', { class: 'ed-table' }, U.el('tbody', null, folios.map((f, k) => U.el('tr', null, U.el('td', null, boxes[k]), U.el('td', null, 'Folio side ' + f),
        U.el('td', { class: 'num' }, lines.filter((l) => l.label === f).length + ' line(s)'), U.el('td', { class: 'help' }, sideCell(f))))))),
    buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Make the file', value: true, kind: 'primary' }] });
    if (!ok) return null;
    const keep = new Set(boxes.filter((b) => b.checked).map((b) => b.dataset.folio));
    const chosen = lines.filter((l) => keep.has(l.label));
    const chosenSides = okSides.filter((x) => keep.has(x.e.label));
    if (!chosen.length && !chosenSides.length) return null;
    let cfg;
    try { cfg = await Pack().contribution(); } catch (err) {
      U.toast('The key that seals contributed lines could not be read from ' + Pack().source() + 'contribute.json (' + (err.message || err) + '): try again online', 'err', 9000);
      return null;
    }
    if (cfg.wordings && !cfg.wordings.includes(rec.wording)) { U.toast('The models’ site no longer takes contributions given on this consent’s wording (' + rec.wording + '): answer the question again in the Manuscript tab', 'warn', 9000); return null; }
    const inst = await packOf(p);
    const H = (inst && inst.manifest.page_height && inst.manifest.page_height.median) || 685;
    const sides = [];
    for (const x of chosenSides) sides.push(await sideImage(p, x.e, x.s, H));
    const pkgs = await RV.sealedPackages(p, chosen, cfg, RV.LIMIT, sides);
    for (const k of pkgs) U.download(k.name, k.blob, 'application/zip');
    const ids = pkgs.map((k) => k.id);
    const what = [chosen.length ? chosen.length + ' lines' : '', sides.length ? sides.length + ' sides' : ''].filter(Boolean).join(', ');
    const url = RV.issueUrl(cfg.inbox, 'contribution', { title: 'Contribution: ' + rec.name + ' (' + what + ')', manuscript: rec.name, ids: ids.join(' '), lines: String(chosen.length), sides: String(sides.length), script: RV.scriptOf(p, rec) });
    record(p, 'contributed', { history: { lines: chosen.length, sides: sides.length, folios: [...keep], files: pkgs.map((k) => k.name), ids, inbox: cfg.inbox, issue: url,
      sent: chosen.map(lineKey), sentSides: chosenSides.map((x) => x.e.label) } });
    rerenderMs();
    await sendDialog(pkgs, url, cfg);
    return { packages: pkgs, url, lines: chosen.length, sides: sides.length };
  };

  async function sendDialog(pkgs, url, cfg) {
    const n = pkgs.reduce((a, k) => a + k.count, 0), ns = pkgs.reduce((a, k) => a + (k.sides || 0), 0), bytes = pkgs.reduce((a, k) => a + k.blob.size, 0);
    const v = await UI.modal({ title: 'Send the contribution', wide: true, className: 'recog-send-dialog', body: U.el('div', null,
      U.el('p', null, 'Saved to your computer: ', pkgs.flatMap((k, i) => [i ? ', ' : '', U.el('code', null, k.name)]), ' (' + n + ' lines' + (ns ? ', ' + ns + ' folio sides' : '') + ', ' + MB(bytes) + '). What ' + (pkgs.length > 1 ? 'they hold is' : 'it holds is') + ' sealed: only the maintainer of the models can open it.'),
      U.el('p', null, 'Now open a new issue in ' + cfg.inbox + ' on GitHub: its form is filled in for you. Drag the file' + (pkgs.length > 1 ? 's' : '') + ' into its “Sealed package” box and submit. The issue is public, the lines and images are not; a bot answers on it once they are registered.'),
      U.el('p', { class: 'help' }, 'Questions: ' + (cfg.email || RV.INBOX.email) + '.')),
    buttons: [{ label: 'Later', value: false, kind: 'ghost' }, { label: 'Open the issue form on GitHub', value: true, kind: 'primary' }] });
    if (v) openUrl(url);
  }

  /* ---------- the panels ---------- */

  function rerenderMs() {
    const A = App(), el = document.getElementById('tab-ms');
    if (A && A.renderMsTab && el && !el.hidden) A.renderMsTab();
  }

  RV.folioSection = function () {
    return [
      U.el('h4', null, 'Recognition'),
      U.el('p', { class: 'help' }, 'Read this side with the recognition models installed in this browser: its lines are proposed in the empty lines of its blocks, for you to correct and accept.'),
      U.el('div', { class: 'btn-row' }, U.el('button', { class: 'btn small', 'data-action': 'recognise', onclick: () => RV.recognise() }, 'Recognise this side…')),
    ];
  };

  RV.msFold = function (p) {
    const out = [];
    const ours = (p.sources || []).filter((s) => s.software === SOFTWARE);
    out.push(U.el('p', { class: 'help' }, ours.length
      ? 'Read in this browser with: ' + ours.map((s) => s.version).join('; ') + '. Each source’s lines and error rate are in “Bring in text”.'
      : 'Folio sides can be read in this browser (Folio tab › Recognise this side…, or ' + ME.Commands.keyLabel('J') + '), with the models of the recognition pack (Settings › Recognition).'));
    const ls = p.layoutSurvey;
    out.push(U.el('p', { class: 'help', 'data-recog': 'layout-survey' }, ls
      ? 'Its layout, from ' + ls.sides + ' folio sides looked at on ' + ls.at.slice(0, 10) + ': ' + (ls.layout ? SHORT[ls.layout] + ' (' + ls.tri + ' of ' + ls.text + ' with text in blocks above and below' + (ls.pan ? ', ' + ls.pan + ' beside too' : '') + ')' : 'too few with text to tell') + (ls.suggested ? '; ' + Model.LAYOUTS[ls.suggested].label + ' was offered, and ' + (ls.answer === 'used' ? 'taken' : 'declined') : '') + '.'
      : 'Its layout is looked at from the sides of its two middle folios before it is first read.'),
    U.el('button', { class: 'btn small', 'data-action': 'check-layout', onclick: async () => { if (!await needPack() || !ME.PdfView.doc || await busy()) return; await RV.checkLayout(p, { force: true }); rerenderMs(); } }, 'Look at its layout again…'));
    out.push(U.el('h4', null, 'Training the models with this manuscript'));
    if (!RV.CONSENT.approved) {
      out.push(U.el('p', { class: 'help recog-draft' }, DRAFT_NOTE), U.el('button', { class: 'btn small ghost', onclick: () => RV.showConsentText() }, 'Read the draft…'));
      return out;
    }
    const r = RV.consentRecord(p);
    const n = RV.corrected(p).length;
    out.push(U.el('p', { class: 'help', 'data-recog': 'consent' }, !r ? 'Not asked yet: its corrected lines are not contributed.'
      : r.answer === 'yes' ? 'You said yes on ' + r.date.slice(0, 10) + ' (wording ' + r.wording + '), as “' + r.name + '”' + (RV.scriptOf(p, r) ? ', ' + RV.scriptOf(p, r) : '') + '. ' + n + ' corrected line(s) can be contributed'
          + (RV.givesSides(r) ? ', and ' + App().entries.filter((e) => !e.orphan && e.pdfPage && !RV.sideForSegmenter(p, e).why).length + ' folio side(s) whose drawn blocks each hold as many lines of text as you gave them.' : '. That wording gives lines only: to give whole folio sides as well, answer again.')
        : r.answer === 'withdrawn' ? 'Consent withdrawn on ' + r.withdrawn.slice(0, 10) + ': nothing more is contributed.'
          : 'You said no on ' + r.date.slice(0, 10) + ': nothing is contributed.'));
    // a yes given on an earlier wording than the present one: the models' site takes the present one only
    const older = !!r && r.answer === 'yes' && r.wording !== RV.CONSENT.version;
    if (older) out.push(U.el('p', { class: 'help', 'data-recog': 'consent-older' }, 'The consent text has changed since (now wording ' + RV.CONSENT.version + '): read it and answer again to go on contributing.'));
    const sent = ((p.consent && p.consent.history) || []).filter((h) => h.what === 'contributed');
    if (sent.length) out.push(U.el('p', { class: 'help' }, 'Contributions made: ' + sent.map((h) => h.date.slice(0, 10) + ' (' + h.lines + ' lines' + (h.sides ? ', ' + h.sides + ' sides' : '') + (h.ids ? ': ' + h.ids.join(', ') : '') + ')').join('; ') + '.'));
    const last = sent.filter((h) => h.issue).pop();
    out.push(U.el('div', { class: 'btn-row' },
      !r || r.answer !== 'yes' || !RV.givesSides(r) || older ? U.el('button', { class: 'btn small', 'data-action': 'answer-consent', onclick: async () => { RV._notNow = null; await RV.askConsent(p); rerenderMs(); } }, r ? 'Answer again…' : 'Answer…') : null,
      r && r.answer === 'yes' ? U.el('button', { class: 'btn small', 'data-action': 'contribute', onclick: () => RV.contribute(p) }, 'Contribute corrected lines…') : null,
      r && r.answer === 'yes' && last ? U.el('button', { class: 'btn small ghost', 'data-action': 'send-again', title: 'The issue form for the files saved on ' + last.date.slice(0, 10), onclick: () => openUrl(last.issue) }, 'Open the issue form again…') : null,
      r && r.answer === 'yes' ? U.el('button', { class: 'btn small ghost', onclick: () => RV.withdraw(p) }, 'Withdraw…') : null,
      r && r.answer === 'withdrawn' && sentIds(p).length ? U.el('button', { class: 'btn small ghost', 'data-action': 'request-withdrawal', onclick: () => RV.requestWithdrawal(p) }, 'Request the withdrawal on GitHub…') : null,
      U.el('button', { class: 'btn small ghost', onclick: () => RV.showConsentText() }, 'Read the consent text…')));
    return out;
  };

  /* ---------- the packs of the site, in Settings ---------- */
  /* A pack reads one language in one script (its manifest's and its index entry's `script`, as sa-Deva), or a
     script-wide model (`deva-Deva`). Settings lists the packs of the language and script chosen there; where none is
     made for that language, those of its script: the segmenter and recogniser go by the script, the language model
     and word spacer by the language. */
  const packTag = (entry) => (entry && (entry.script === 'deva-Deva' || RV.TAG.test(entry.script || '')) ? entry.script : 'sa-Deva');
  const tagName = (tag) => {
    if (tag === 'deva-Deva') return 'Devanagari, any language';
    const [l, s] = String(tag).split('-');
    return ME.Langs ? ME.Langs.langName(l) + ' in ' + ME.Langs.scriptName(s) : tag;
  };
  /* The language-script pairs the site's packs read (its index of 30 November 2026, Manuscribe 0.14.2). Settings ›
     Recognition offers these, not every language and script of ISO, so that its two lists hold what can be read; with
     them, those of the packs the site listed when it was last read (a pack published since: prefs.siteTags), those of
     the packs in this browser, and the one chosen before. With a `deva-Deva` pack, it also offers Devanagari for the
     languages whose own script is Devanagari and the Devanagari pairs in RV.SCRIPTS. A manuscript of another language
     in one of these scripts is still read, by its script's pack. */
  RV.READ = ['sa-Deva', 'la-Latn', 'grc-Grek', 'cu-Cyrl', 'cu-Glag', 'ka-Geor', 'xcl-Armn', 'ar-Arab', 'he-Hebr', 'he-Samr',
    'syr-Syrc', 'gez-Ethi', 'ml-Mlym', 'ta-Taml', 'te-Telu', 'kn-Knda', 'th-Thai', 'km-Khmr', 'my-Mymr', 'ko-Kore', 'ja-Jpan', 'lzh-Hant'];
  let devanagariTags;
  const allDevanagariTags = () => {
    if (!devanagariTags) {
      const languages = ME.Langs.languages().filter(([lang]) => ME.Langs.ownScript(lang) === 'Deva').map(([lang]) => lang + '-Deva');
      devanagariTags = [...new Set(RV.SCRIPTS.filter((t) => t.endsWith('-Deva')).concat(languages))];
    }
    return devanagariTags;
  };
  RV.offered = function (extra) {
    const prefs = Pack().prefs();
    const all = RV.READ.concat(Array.isArray(prefs.siteTags) ? prefs.siteTags : [], extra || [], [prefs.want]);
    const offered = all.filter((t) => RV.TAG.test(t || ''));
    if (all.includes('deva-Deva')) offered.push(...allDevanagariTags());
    return [...new Set(offered)];
  };
  // the languages of those pairs, Sanskrit first and the others by name; the scripts of a language, its own first
  RV.offeredLangs = (tags) => {
    const L = ME.Langs, langs = [...new Set(tags.map((t) => t.split('-')[0]))];
    return langs.sort((a, b) => (a === L.FIRST ? -1 : b === L.FIRST ? 1 : L.langName(a).localeCompare(L.langName(b))));
  };
  RV.offeredScripts = (tags, lang) => {
    const L = ME.Langs, own = L.ownScript(lang), sc = tags.filter((t) => t.split('-')[0] === lang).map((t) => t.split('-')[1]);
    return [...new Set(sc)].sort((a, b) => (a === own ? -1 : b === own ? 1 : L.scriptName(a).localeCompare(L.scriptName(b))));
  };
  RV.offeredOutputScripts = (tags, lang) => {
    // Output scripts offered for the given language.
    // Since tags are language-Script (2-part), we derive output scripts
    // from the set of installed packs and common translit targets.
    const L = ME.Langs;
    const own = L.ownScript(lang);
    // Start with the language's own script as the default output option
    const scripts = own ? [own] : [];
    // Add common output script targets that translit.js supports
    // when converting from Devanagari: IAST, ITRANS, HK, SLP1
    const commonOutput = ['IAST', 'ITRANS', 'HK', 'SLP1'];
    for (const sc of commonOutput) {
      // Only add if it's not the own script and not already in the list
      if (sc !== own && !scripts.includes(sc)) scripts.push(sc);
    }
    // Sort: own script first, then alphabetical by script name
    return scripts.sort((a, b) => (a === own ? -1 : b === own ? 1 : L.scriptName(a).localeCompare(L.scriptName(b))));
  };

  RV.packsFor = function (idx, want) {
    const [wl, ws] = String(want || 'sa-Deva').split('-');
    const all = (idx.packs || []).slice().sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')));
    const script = all.filter((pk) => packTag(pk).split('-')[1] === ws);
    const lang = script.filter((pk) => packTag(pk).split('-')[0] === wl);
    const scriptWide = script.filter((pk) => packTag(pk) === 'deva-Deva');
    const pool = lang.length ? [...lang, ...scriptWide.filter((pk) => !lang.includes(pk))] : script;
    if (!pool.length) return { packs: [], latest: null, selected: null, preferred: false, sameLanguage: false };
    const latest = pool.some((pk) => pk.id === idx.latest) ? idx.latest : pool[pool.length - 1].id;
    const prefs = Pack().prefs(), saved = prefs.packChoices && prefs.packChoices[want];
    const selected = pool.some((pk) => pk.id === saved) ? saved : latest;
    return { packs: pool, latest, selected, preferred: selected !== latest, older: pool.filter((pk) => pk.id !== selected).reverse(),
      sameLanguage: !!lang.length || !!scriptWide.length };
  };
  const PART_LABEL = { runtime: 'ONNX Runtime Web', segmenter: 'Segmenter', recogniser: 'Recogniser', lm: 'Language model', spacer: 'Word spacer' };
  const PART_DOES = {
    runtime: 'runs the models in this browser',
    segmenter: 'finds the lines of a folio side',
    recogniser: 'reads the lines',
    lm: 'settles a doubtful letter by how Sanskrit runs',
    spacer: 'puts in word spaces',
  };
  const PART_WITHOUT = { lm: 'Lines are read letter by letter, as the recogniser sees them.', spacer: 'Lines come without word spaces.' };
  const partName = (pl, k) => (k === 'runtime' ? PART_LABEL[k] + ' ' + pl.runtime.version + (pl.runtime.variant === 'webgpu' ? ' (WebGPU and WebAssembly)' : ' (WebAssembly)')
    : k === 'lm' ? PART_LABEL[k] : PART_LABEL[k] + ' ' + runOf(pl.manifest, k));

  // a pack of the site: its parts with their sizes, the required ones ticked for good, the optional ones as chosen;
  // what the parts ticked take in all and what of it is to be fetched; fetch(plan, the optional parts wanted)
  function packCard(pl, m, fetch, choice, selectPack) {
    const isDefault = pl.pack === choice.latest, isSelected = pl.pack === choice.selected;
    const card = U.el('div', { class: 'recog-pack' + (isDefault ? ' newest' : ''), 'data-recog': 'pack', 'data-pack': pl.pack });
    const mine = !!m && m.pack === pl.pack && m.source === pl.source;
    const made = String(pl.manifest.created || (pl.entry && pl.entry.created) || '').slice(0, 10);
    card.append(U.el('p', { class: 'recog-pack-head' }, U.el('strong', null, pl.pack),
      isDefault ? U.el('span', { class: 'recog-tag newest' }, 'system default') : isSelected ? U.el('span', { class: 'recog-tag' }, 'preferred') : null,
      ' reads ' + tagName(pl.manifest.script || packTag(pl.entry)), made ? ' · made ' + made : '', mine ? ' · in this browser' : ''));
    if (pl.problem) { card.append(U.el('p', { class: 'help' }, 'Not for this Manuscribe: ' + pl.problem + '.')); return card; }
    const ticks = {};
    const total = U.el('p', { class: 'help', 'data-recog': 'pack-total' });
    const btn = U.el('button', { class: 'btn small' + (isSelected ? ' primary' : ''), 'data-action': 'fetch-pack', onclick: () => fetch(pl, pl.parts.filter((pt) => !pt.required && ticks[pt.part].checked).map((pt) => pt.part)) });
    const select = U.el('button', { class: 'btn small ghost', 'data-action': 'choose-recog-pack', 'data-pack': pl.pack, disabled: isSelected,
      onclick: () => selectPack(pl.pack) }, isSelected ? 'Selected' : 'Use this pack');
    const update = () => {
      const want = pl.parts.filter((pt) => ticks[pt.part].checked);
      const all = want.reduce((a, pt) => a + pt.bytes, 0), toFetch = want.reduce((a, pt) => a + pt.toFetch, 0);
      const everything = pl.parts.reduce((a, pt) => a + pt.bytes, 0);
      const letGo = mine && pl.parts.some((pt) => !pt.required && !ticks[pt.part].checked && Pack().hasPart(m, pt.part));
      total.textContent = 'The parts ticked: ' + MB(all) + (toFetch === all ? ' to fetch' : toFetch ? ', of which ' + MB(toFetch) + ' to fetch (the rest is in this browser already)' : ', all in this browser already')
        + (all < everything ? '; the whole pack ' + MB(everything) : '') + '.';
      btn.disabled = mine && !letGo && !toFetch;
      btn.textContent = btn.disabled ? 'Installed' : toFetch ? 'Fetch ' + MB(toFetch) : 'Install the parts ticked';
    };
    const rows = pl.parts.map((pt) => {
      const here = mine && Pack().hasPart(m, pt.part);
      ticks[pt.part] = U.el('input', { type: 'checkbox', checked: pt.required || (mine ? here : true), disabled: pt.required, 'data-part': pt.part, 'aria-label': PART_LABEL[pt.part], onchange: update });
      return U.el('tr', { 'data-part': pt.part },
        U.el('td', null, ticks[pt.part]),
        U.el('td', null, partName(pl, pt.part), U.el('div', { class: 'help' }, PART_DOES[pt.part] + (pt.required ? '' : '. Without it: ' + PART_WITHOUT[pt.part].charAt(0).toLowerCase() + PART_WITHOUT[pt.part].slice(1)))),
        U.el('td', null, U.el('span', { class: 'recog-tag ' + (pt.required ? 'required' : 'optional') }, pt.required ? 'required' : 'optional')),
        U.el('td', { class: 'num' }, MB(pt.bytes)),
        U.el('td', { class: 'help' }, here ? 'installed' : pt.kept ? 'in this browser already' : pt.toFetch < pt.bytes ? MB(pt.toFetch) + ' to fetch' : ''));
    });
    card.append(U.el('table', { class: 'ed-table recog-parts' }, U.el('tbody', null, rows)), total, U.el('div', { class: 'btn-row' }, btn, select));
    update();
    return card;
  }

  // an outside model in About the pack (a segmenter or a recogniser), with where it was published, its licence and
  // its makers, and, where Manuscribe fetches it from there, that it does; null for Manuscribe's own
  function outsideItem(man, k, label, size) {
    const mod = man.models[k], s = mod && mod.source;
    if (!(s && typeof s === 'object')) return null;
    return U.el('li', { 'data-part': k }, label + ' ' + (mod.run || s.name || k) + size + ', an outside model adapted for Manuscribe (' + (s.licence || mod.licence || '') + (mod.fetch ? '; fetched from where its makers publish it' : '') + '): ',
      s.homepage ? U.el('a', { href: s.homepage, target: '_blank', rel: 'noopener' }, s.homepage) : '', s.credit ? '. ' + s.credit + '.' : '.');
  }
  // the recogniser in About the pack: Manuscribe's own with its lineage; an adapted one as above
  function recogniserItem(man, size, lineage) {
    return outsideItem(man, 'recogniser', 'Recogniser', size)
      || U.el('li', { 'data-part': 'recogniser' }, 'Recogniser ' + runOf(man, 'recogniser') + size + (lineage ? ', trained ' + lineage : '') + '. It reads the hands it learned from well, others poorly.');
  }

  RV.settingsPanel = function () {
    const host = U.el('div', { class: 'recog-settings', 'data-recog': 'settings' });
    const draw = async () => {
      // the pack shown is the one for the language and script chosen below (sa-Deva unless another was chosen)
      const prefs = Pack().prefs(), want0 = RV.TAG.test(prefs.want || '') ? prefs.want : Pack().TAG0;
      const m = await Pack().installedFor(want0), all = await Pack().installedAll();
      host.innerHTML = '';
      const status = U.el('div', { class: 'recog-status', 'data-recog': 'installed' });
      // what each part of the installed pack is, and what it learned from: at the foot of the panel, under About the pack
      const partsBox = U.el('div', { class: 'recog-about-parts', 'data-recog': 'parts' });
      if (m) {
        const man = m.manifest, cards = (k) => (man.models[k] && man.models[k].card) || {};
        const lineage = (cards('recogniser').lineage || []).slice().reverse().map((s) => s.run + ' on ' + s.manuscript).join(', then ');
        const segMs = Object.keys(cards('segmenter').manuscripts || {}).length;
        const parts = {};
        Pack().keptParts(m).forEach((pt) => { parts[pt.part] = pt; });
        const size = (k) => (parts[k] ? ' (' + MB(parts[k].bytes) + ')' : '');
        const left = (k) => U.el('li', { 'data-part': k }, PART_LABEL[k] + ': not installed. ' + PART_WITHOUT[k] + ' Tick it in the pack below to fetch it.');
        const hasLm = Pack().hasPart(m, 'lm');
        const useLm = U.el('input', { type: 'checkbox', checked: prefs.lm !== false, 'data-recog': 'use-lm', onchange: () => { Pack().savePrefs({ lm: useLm.checked }); RV.stop(); } });
        status.append(
          U.el('p', null, U.el('strong', null, man.pack), ' · reads ' + tagName(Pack().tagOf(man)) + ' · ' + MB(m.bytes) + ' in this browser · installed ' + m.date.slice(0, 10) + ' · from ' + (m.source === 'files' ? 'files on disk' : m.source)),
          hasLm ? U.el('label', { class: 'field checkbox' }, useLm, U.el('span', null, 'Read with the language model (untick to read letter by letter, as the recogniser sees them)')) : null);
        partsBox.append(
          U.el('ul', { class: 'help' },
            outsideItem(man, 'segmenter', 'Segmenter', size('segmenter')) || U.el('li', { 'data-part': 'segmenter' }, 'Segmenter ' + runOf(man, 'segmenter') + size('segmenter') + (segMs ? ', learned from ' + segMs + ' manuscripts' : '')),
            recogniserItem(man, size('recogniser'), lineage),
            !(man.lm && man.lm.components) ? U.el('li', null, 'No language model in this pack: lines are read letter by letter, as the recogniser sees them.')
              : hasLm ? U.el('li', { 'data-part': 'lm' }, 'Language model' + size('lm') + ': ' + man.lm.components.map((c) => c.name + ' (' + (c.order || 6) + '-gram of ' + (c.letters ? Math.round(c.letters / 1e6 * 10) / 10 + ' M letters' : 'text') + ', weight ' + c.weight + ')').join(' and ') + '. A doubtful letter is settled by how Sanskrit runs.') : left('lm'),
            !man.models.spacer ? U.el('li', null, 'No word spacer in this pack.')
              : Pack().hasPart(m, 'spacer') ? U.el('li', { 'data-part': 'spacer' }, 'Word spacer ' + runOf(man, 'spacer') + size('spacer') + (cards('spacer').texts ? ', learned from ' + cards('spacer').texts : '')) : left('spacer'),
            U.el('li', { 'data-part': 'runtime' }, 'ONNX Runtime Web ' + m.runtime.version + size('runtime') + ' (' + m.runtime.licence + '), ' + (m.runtime.variant === 'webgpu' ? 'with WebGPU' : 'WebAssembly only')),
            U.el('li', null, 'Weights under ' + licencesOf(man) + '.')));
      } else status.append(U.el('p', null, 'No recognition pack for ' + tagName(want0) + ' in this browser yet.'));
      // the packs kept for other languages and scripts, each with its own Remove
      const otherPacks = all.filter((r) => !m || r.id !== m.id);
      if (otherPacks.length) status.append(U.el('div', { class: 'recog-others', 'data-recog': 'other-packs' },
        U.el('p', { class: 'help' }, 'Also in this browser:'),
        U.el('ul', { class: 'help' }, otherPacks.map((r) => U.el('li', { 'data-pack': r.pack }, r.pack + ' · reads ' + tagName(Pack().tagOf(r.manifest)) + ' · ' + MB(r.bytes) + ' ',
          U.el('button', { class: 'btn small ghost', 'data-action': 'remove-other-pack', onclick: async () => { if (await UI.confirm('Remove the recognition pack ' + r.pack + ' (' + tagName(Pack().tagOf(r.manifest)) + ') from this browser? Lines already proposed stay.', { ok: 'Remove', danger: true })) { RV.stop(); await Pack().remove(Pack().tagOf(r.manifest), r.pack); draw(); } } }, 'Remove'))))));
      const src = U.el('input', { type: 'text', value: Pack().source(), 'aria-label': 'Site of the recognition packs', 'data-recog': 'source' });
      // the language and script of the manuscripts to read: those the packs read (RV.offered), Sanskrit in Devanagari
      // first and by default
      const L = ME.Langs, [l0, s0] = (RV.TAG.test(prefs.want || '') ? prefs.want : 'sa-Deva').split('-');
      let tags = RV.offered(all.map((r) => Pack().tagOf(r.manifest)));
      const wLang = U.el('select', { 'data-recog': 'want-lang', 'aria-label': 'Language of the manuscripts to read' });
      const wScript = U.el('select', { 'data-recog': 'want-script', 'aria-label': 'Script of the manuscripts to read' });
      const wOutputScript = U.el('select', { 'data-recog': 'want-output-script', 'aria-label': 'Output script for transcribed text' });
      const fillLangs = (keep) => { wLang.replaceChildren(...RV.offeredLangs(tags).map((c) => U.el('option', { value: c }, L.langName(c)))); wLang.value = [...wLang.options].some((o) => o.value === keep) ? keep : L.FIRST; };
      const fillScripts = (keep) => { wScript.replaceChildren(...RV.offeredScripts(tags, wLang.value).map((c) => U.el('option', { value: c }, L.scriptName(c)))); if ([...wScript.options].some((o) => o.value === keep)) wScript.value = keep; };
      const fillOutputScripts = (keep) => { wOutputScript.replaceChildren(...RV.offeredOutputScripts(tags, wLang.value).map((c) => U.el('option', { value: c }, L.scriptName(c)))); if ([...wOutputScript.options].some((o) => o.value === keep)) wOutputScript.value = keep; };
      const wantOutputTag = () => wLang.value + '-' + wScript.value + '-' + wOutputScript.value;
      fillLangs(l0);
      fillScripts(s0);
      fillOutputScripts();  // <-- added: populate output script dropdown on initial load
      wLang.addEventListener('change', () => { fillScripts(null); fillOutputScripts(null); Pack().savePrefs({ want: wantTag(), wantOutputScript: wantOutputTag() }); draw(); });
      wScript.addEventListener('change', () => { fillOutputScripts(null); Pack().savePrefs({ want: wantTag(), wantOutputScript: wantOutputTag() }); draw(); });
      wOutputScript.addEventListener('change', () => { Pack().savePrefs({ wantOutputScript: wantOutputTag() }); draw(); });
      const list = U.el('div', { class: 'recog-list', 'data-recog': 'packs' });
      const bar = U.el('progress', { max: 1, value: 0, hidden: true }), say = U.el('p', { class: 'help', 'data-recog': 'progress' });
      const progress = (pr) => { bar.hidden = false; bar.value = pr.total ? pr.got / pr.total : 0; say.textContent = pr.name + ' · ' + MB(pr.got) + (pr.total ? ' of ' + MB(pr.total) : ''); };
      const done = (rec) => { bar.hidden = true; say.textContent = ''; U.toast('Recognition pack ' + rec.pack + ' installed in this browser' + (rec.fetched < rec.bytes ? ' (' + MB(rec.fetched) + ' fetched; the rest was here already)' : ''), 'ok'); RV.stop(); draw(); };
      const fail = (err) => { bar.hidden = true; say.textContent = ''; U.toast(err.message || String(err), 'err', 8000); };
      const fetchPack = (pl, want) => Pack().install(pl.source, pl.pack, progress, want).then(done, fail);
      const installedForPlan = (pl) => all.find((r) => r.pack === pl.pack
        && Pack().tagOf(r.manifest) === Pack().tagOf(pl.manifest)) || null;
      const check = async () => {
        list.innerHTML = '';
        const url = src.value.trim();
        Pack().setSource(url);
        list.append(U.el('p', { class: 'help' }, 'Reading the site…'));
        try {
          const idx = await Pack().catalogue(url);
          // a pack of a language or script published since this Manuscribe: offered from now on
          const site = [...new Set((idx.packs || []).map(packTag))];
          const newPair = site.some((t) => RV.TAG.test(t) && !tags.includes(t));
          const newScriptPack = site.includes('deva-Deva') && !(prefs.siteTags || []).includes('deva-Deva');
          if (newPair || newScriptPack) {
            Pack().savePrefs({ siteTags: site });
            tags = RV.offered(all.map((r) => Pack().tagOf(r.manifest)));
            const keepS = wScript.value;
            fillLangs(wLang.value);
            fillScripts(keepS);
          }
          const want = wantTag(), mine = RV.packsFor(idx, want);
          if (mine.latest) {
            const defaults = Object.assign({}, Pack().prefs().packDefaults || {});
            if (defaults[want] !== mine.latest) Pack().savePrefs({ packDefaults: Object.assign(defaults, { [want]: mine.latest }) });
          }
          list.innerHTML = '';
          if (!mine.latest) {
            list.append(U.el('p', { class: 'help', 'data-recog': 'no-pack' }, 'No pack on this site reads ' + ME.Langs.scriptName(want.split('-')[1]) + ' yet. Packs for other languages and scripts can be published on any site of the same form: give its address above. The packs here read ' + [...new Set((idx.packs || []).map((pk) => tagName(packTag(pk))))].join(', ') + '.'));
            return;
          }
          const selected = await Pack().plan(url, mine.selected, idx), older = mine.older;
          if (!mine.sameLanguage) list.append(U.el('p', { class: 'help', 'data-recog': 'other-language' }, 'No pack here is made for ' + tagName(want) + '. These read ' + ME.Langs.scriptName(want.split('-')[1]) + ' but were made for another language: their segmenter and recogniser go by the script, and serve; their language model and word spacer are for that language, and are best left out.'));
          const selectPack = (packId) => {
            const choices = Object.assign({}, Pack().prefs().packChoices || {});
            if (packId === mine.latest) delete choices[want]; else choices[want] = packId;
            Pack().savePrefs({ packChoices: choices });
            RV.stop();
            draw();
          };
          if (mine.preferred) list.append(U.el('div', { class: 'btn-row' },
            U.el('button', { class: 'btn small ghost', 'data-action': 'default-recog-pack', onclick: () => selectPack(mine.latest) }, 'Use system default')));
          list.append(packCard(selected, installedForPlan(selected), fetchPack, mine, selectPack));
          if (older.length) {
            const det = U.el('details', { class: 'recog-older', 'data-recog': 'older' }, U.el('summary', null, 'Other models (' + older.length + ')'));
            det.addEventListener('toggle', async () => {
              if (!det.open || det.dataset.read) return;
              det.dataset.read = '1';
              for (const pk of older) {
                const slot = U.el('p', { class: 'help' }, pk.id + ': reading its manifest…');
                det.append(slot);
                try {
                  const pl = await Pack().plan(url, pk.id, idx);
                  slot.replaceWith(packCard(pl, installedForPlan(pl), fetchPack, mine, selectPack));
                } catch (err) { slot.textContent = pk.id + ': ' + (err.message || err); }
              }
            });
            list.append(det);
          }
        } catch (err) { list.innerHTML = ''; list.append(U.el('p', { class: 'help' }, 'Could not read the site: ' + (err.message || err))); }
      };
      // a folder's files (the site's folder, a pack's, a runtime's)
      const pickFolder = () => new Promise((resolve) => {
        const inp = U.el('input', { type: 'file', multiple: true, webkitdirectory: true });
        inp.addEventListener('change', () => resolve(Array.from(inp.files)));
        inp.addEventListener('cancel', () => resolve([]));
        inp.click();
      });
      // a pack's files, one by one: its manifest.json and the models wanted (the folder's files, as one chooses them)
      const pickFiles = () => new Promise((resolve) => {
        const inp = U.el('input', { type: 'file', multiple: true, accept: '.json,.onnx,.gz,.mjs,.wasm' });
        inp.addEventListener('change', () => resolve(Array.from(inp.files)));
        inp.addEventListener('cancel', () => resolve([]));
        inp.click();
      });
      // a pack's folder (or files); where the runtime is in none of its files, and not in this browser either, its folder next
      const fromFiles = async (one) => {
        const first = one === true ? await pickFiles() : await pickFolder();
        if (!first.length) return;
        try { done(await Pack().installFiles(first, progress, { verify: one === true })); } catch (err) {
          if (err.code !== 'runtime') { fail(err); return; }
          if (!await UI.confirm(err.message + '. Choose that folder now?', { title: 'The runtime’s folder', ok: 'Choose its folder…' })) return;
          const second = await pickFolder();
          if (second.length) Pack().installFiles(first.concat(second), progress, { verify: one === true }).then(done, fail);
        }
      };
      // the way the models run: WebGPU where the browser has it, except Safari's engine, where WebAssembly unless chosen
      const bk = prefs.backend === 'webgpu' || prefs.backend === 'wasm' ? prefs.backend : 'auto';
      const backend = U.el('select', { 'aria-label': 'How the models run', 'data-recog': 'backend', onchange: () => { Pack().savePrefs({ backend: backend.value }); RV.stop(); } },
        U.el('option', { value: 'auto', selected: bk === 'auto' }, Pack().webkit() ? 'WebAssembly, as Safari is best served (WebGPU holds memory Safari never gives back)' : 'WebGPU where this browser has it (faster), else WebAssembly'),
        U.el('option', { value: 'webgpu', selected: bk === 'webgpu' }, 'WebGPU where this browser has it, in Safari too (twice as fast there, but about 1.3 GB held until the page is closed)'),
        U.el('option', { value: 'wasm', selected: bk === 'wasm' }, 'WebAssembly only (slower; its memory is given back two minutes after reading)'));
      const dv = ME.HTR ? ME.HTR.doubtBelow() : 70;
      const dSay = (v) => (v > 0 ? 'under ' + v + ' %' : 'none marked');
      const dOut = U.el('output', { 'data-recog': 'doubt-value' }, dSay(dv));
      const doubt = U.el('input', { type: 'range', min: 0, max: 100, step: 1, value: dv, 'aria-label': 'Mark the letters the model was unsure of: those under this probability', 'data-recog': 'doubt', oninput: () => {
        dOut.textContent = dSay(+doubt.value);
        Pack().savePrefs({ doubtPct: +doubt.value });
        const A = App();
        if (ME.HTR && A && A.project && A.entries[A.idx]) ME.HTR.doubt(A.project, A.entries[A.idx].label);
      } });
      const ask = U.el('input', { type: 'checkbox', checked: !!prefs.askTraining && RV.CONSENT.approved, disabled: !RV.CONSENT.approved, 'data-recog': 'ask', onchange: () => Pack().savePrefs({ askTraining: ask.checked }) });
      host.append(
        U.el('h4', null, 'Recognition pack'), status,
        U.el('div', { class: 'row2' },
          U.el('label', { class: 'field' }, U.el('span', null, 'Language of the manuscripts'), wLang),
          U.el('label', { class: 'field' }, U.el('span', null, 'Their script'), wScript),
          U.el('label', { class: 'field' }, U.el('span', null, 'Output script'), wOutputScript)),
        U.el('label', { class: 'field' }, U.el('span', null, 'Site'), src),
        U.el('div', { class: 'btn-row' },
          U.el('button', { class: 'btn small', 'data-action': 'check-packs', onclick: check }, 'Read the site again'),
          U.el('button', { class: 'btn small ghost', onclick: () => fromFiles(false) }, 'Read a pack from a folder…'),
          U.el('button', { class: 'btn small ghost', 'data-action': 'pack-files', title: 'A pack’s manifest.json and the models you want from it (segmenter, recogniser, language model, word spacer): a part left out is kept if this browser has it already. Every file is checked against the manifest, so that the parts of two packs are never mixed', onclick: () => fromFiles(true) }, 'Choose model files…'),
          m ? U.el('button', { class: 'btn small ghost', 'data-action': 'remove-pack', onclick: async () => { if (await UI.confirm('Remove the recognition pack ' + m.pack + ' (' + tagName(Pack().tagOf(m.manifest)) + ') from this browser? Lines already proposed stay.', { ok: 'Remove', danger: true })) { RV.stop(); await Pack().remove(Pack().tagOf(m.manifest), m.pack); draw(); } } }, 'Remove') : null),
        list, bar, say,
        U.el('label', { class: 'field' }, U.el('span', null, 'How the models run'), backend),
        U.el('label', { class: 'field recog-doubt' }, U.el('span', null, 'Mark the letters the model was unsure of, in lines proposed and not yet changed or accepted: ', dOut), doubt),
        U.el('h4', null, 'Training the models'),
        U.el('label', { class: 'field checkbox' }, ask, U.el('span', null, 'Ask me, for each manuscript I read here, whether its corrected lines may help train the recognition models')),
        U.el('p', { class: 'help' + (RV.CONSENT.approved ? '' : ' recog-draft') }, RV.CONSENT.approved ? 'Off unless you tick it. Nothing is ever contributed without a yes for that manuscript, and then only as a sealed file you send yourself, attached to a GitHub issue.' : DRAFT_NOTE),
        U.el('button', { class: 'btn small ghost', onclick: () => RV.showConsentText() }, 'Read the consent text…'),
        U.el('h4', null, 'About the pack'), partsBox,
        U.el('p', { class: 'help', 'data-recog': 'about-pack' }, 'The models that read folio sides (a line segmenter, a line recogniser for Devanagari, a language model of Sanskrit and a Sanskrit word spacer) and the runtime that runs them, fetched once and installed in this browser: recognition then runs here, offline, and sends nothing anywhere. The runtime, the segmenter and the recogniser are required; the language model and the word spacer may be left out. A file already in this browser (the same checksum) is not fetched again, and every file is checked against the checksum its manifest gives.'),
        U.el('p', { class: 'help', 'data-recog': 'about-doubt' }, 'The letters the model was unsure of: each letter read has the model\'s own probability for it, and the ones under the threshold chosen above are put on a red ground, so that proofreading goes to them first; a line loses its marks once you change or accept it. Measured on three manuscripts\' corrected pages: under 50 %, the fewest marks, about half of them mistakes, a tenth of the mistakes; under 70 % (the threshold to begin with), about a third of the mistakes, a quarter of the marks wrong; under 90 %, more than half the mistakes, the most marks. 0 marks none. Many mistakes are made with confidence, though (a letter or a virama left out has no letter to mark), so a line without marks still needs reading.'));
      check();          // the site's newest pack at once: reading index.json and one manifest sends nothing
    };
    draw();
    return host;
  };

  // the palette and the tag key with J
  if (ME.Commands && ME.Commands.REG && !ME.Commands.REG.some((c) => c.id === 'recognise')) {
    ME.Commands.REG.push({ id: 'recognise', label: 'Recognise folio sides…', key: 'J', group: 'tools', desc: 'Read this folio side (or this and the next) with the recognition models installed in this browser (Settings › Recognition): its lines are proposed in the empty lines of its blocks.', run: () => RV.recognise() });
  }

  ME.RecogView = RV;
})(window.ME);
