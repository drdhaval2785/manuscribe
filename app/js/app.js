'use strict';
/* Application shell: start screen, project lifecycle, folio navigation, side panel,
   calibration, settings, help, autosave and backups. */
(function (ME) {
  const { U, TEI, Model, Store, PdfView, Editor, Commands, Export, UI, Translit, Importer } = ME;

  const App = {
    project: null,
    entries: [],
    idx: 0,
    pageSizes: {},
    fileHandle: null,
    saveState: 'saved',
    lastSaved: 0,
  };
  ME.App = App;

  const $ = (id) => document.getElementById(id);
  const entry = () => App.entries[App.idx];

  /* ---------- boot ---------- */

  App.boot = async function () {
    await Store.open();
    if (ME.Safety) ME.Safety.start();
    TEI.workLabel = Commands.workLabel;
    // dialog text boxes for manuscript text type with the same scheme as the folio; in an edition, with the edition's
    Translit.attachToInputs((el) => (el && el.closest && el.closest('[data-typing="edition"]') && ME.CollateView.typing ? ME.CollateView.typing : App.project && App.project.settings));
    UI.translitBadge = () => {
      const tl = App.project && App.project.settings.translit;
      return tl && tl !== 'off' ? Translit.SCHEMES[tl].short : '';
    };
    PdfView.init($('pdf-view'), {
      onPageSize: onPageSize,
      onPaper: (rgb) => Editor.applyPaper(rgb),
      onFileDrop: (f) => App.replacePdf(f),
      onZoom: (z) => { $('pdf-zoom').textContent = Math.round(z * 100) + '%'; if (ME.Narrow && ME.Narrow.on()) { ME.Narrow.save({ pdf: z }); return; } if (App.project) { App.project.ui.pdfZoom = z; App.changed(true); } },
      onFollow: (on) => { $('btn-follow').hidden = on; },
      onPick: (x, y) => App.pickLine(x, y),
      // View › Segmenter's lines: what recognition found on the side shown
      segmentsFor: (e) => (App.project ? Model.foundLines(App.project, e) : null),
    });
    Editor.init($('editor-pane'), {
      onChange: () => App.changed(),
      onLineFocus: onLineFocus,
      onCaret: onCaret,
      onLinesChange: (box, n) => App.setLines(box, n),
      onAddLine: (box) => App.addLine(box),
      onRemoveLine: (box) => App.removeLastLine(box),
      onGrowLines: (box, n, focus) => { const pg = Model.page(App.project, entry().label); pg.lines = Object.assign(pg.lines || {}, { [box === 'gloss' ? 'main' : box]: n }); App.changed(); rerender(focus); },
      onRerender: (focus) => rerender(focus),
      onMulti: () => updateStatus(Editor.current),
      // a selection running on to the next folio side (or back): shown, the selection kept. -> its label, or null
      onCrossFolio: async (dir) => {
        const idx = App.idx + dir;
        if (idx < 0 || idx >= App.entries.length) return null;
        await App.go(idx, { noFocus: true, keepMulti: true });
        return entry().label;
      },
      onEditChip: (el) => Commands.editTag(el),
    });
    Commands.buildToolbar($('toolbar'));
    wireChrome();
    ME.Edition.init();
    document.addEventListener('keydown', Commands.onKeyDown, true);
    window.addEventListener('beforeunload', () => { App.flush(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) App.flush(); });
    if (Store.fallback) $('storage-warning').hidden = false;

    const last = localStorage.getItem('lipikara.last');
    if (last && (await Store.getProject(last))) await App.open(last);
    else await App.showStart();
  };

  /* ---------- saving ---------- */

  const saveSoon = U.debounce(() => App.save(), 700);

  /* The fonts a transcription needs on screen (FontLib.forScreen): for the script it is typed in and the scripts in
     its text, each fetched once and kept; nothing for a script the browser sets well. The folio is laid out again
     when a font comes in. */
  const textOfPages = (p, max) => {
    let t = '';
    for (const pg of Object.values(p.pages || {})) for (const ls of Object.values(pg.boxes || {})) { t += (ls || []).join(' ') + ' '; if (t.length > max) return t; }
    return t;
  };
  const folioText = () => { const p = App.project, e = entry(); const pg = p && e && p.pages[e.label]; return pg ? Object.values(pg.boxes || {}).map((ls) => (ls || []).join(' ')).join(' ') : ''; };
  function screenFonts(text) {
    const p = App.project;
    if (!p || !ME.FontLib) return;
    ME.FontLib.forScreen(p.meta.textLang, text, () => { if (App.project === p && App.entries && entry()) { try { rerender(); } catch (e) { /* the next render has it */ } } });
  }

  App.changed = function (quiet) {
    if (!App.project) return;
    App.project.modified = Date.now();
    if (!quiet) setSaveState('dirty');
    saveSoon();
    if (!quiet) updateProgress();
  };

  /* A change made by recognition, side after side: saved once a minute while it reads, and at once when it stops
     (RecogView calls App.save; App.flush, on leaving the page or the project, saves it too), not 700 ms after each side
     as a change typed is. Every save writes the whole project, and writing it after each side of a long manuscript
     took Safari's memory to its limit. A change the user makes meanwhile is saved as before, recognition's with it. */
  let saveLater = null;
  App.changedLater = function () {
    if (!App.project) return;
    App.project.modified = Date.now();
    if (App.saveState !== 'dirty') setSaveState('later');
    if (!saveLater) saveLater = setTimeout(() => { saveLater = null; App.save(); }, App.SAVE_WHILE_READING_MS);
    updateProgress();
  };
  // (read when a wait begins: a test may shorten it)
  App.SAVE_WHILE_READING_MS = 60 * 1000;

  App.save = async function () {
    if (!App.project) return;
    // whatever was waiting for its minute goes with this save
    if (saveLater) { clearTimeout(saveLater); saveLater = null; }
    try {
      await Store.putProject(App.project);
      App.lastSaved = Date.now();
      // a script typed for the first time gets its font
      screenFonts(folioText());
      setSaveState('saved');
    } catch (e) {
      console.error(e);
      setSaveState('error');
      U.toast('Could not save in the browser: ' + e.message + ' — use Backup to save a copy', 'err', 6000);
    }
  };

  App.flush = function () {
    const a = document.activeElement;
    if (a && a.classList && a.classList.contains('line')) Editor.commit(a);
    saveSoon.flush();
    if (App.project && (App.saveState === 'dirty' || App.saveState === 'later')) App.save();
  };

  function setSaveState(s) {
    App.saveState = s;
    const el = $('save-status');
    el.className = 'save-status ' + s;
    el.textContent = s === 'dirty' ? 'Saving…' : s === 'later' ? 'Saving each minute' : s === 'error' ? 'Not saved!' : 'Saved';
    el.title = s === 'saved' ? 'All changes are saved in this browser' + (App.lastSaved ? ' (' + new Date(App.lastSaved).toLocaleTimeString() + ')' : '')
      : s === 'later' ? 'Recognition is reading folio sides: what it reads is saved in this browser once a minute, and when it stops' + (App.lastSaved ? ' (last saved ' + new Date(App.lastSaved).toLocaleTimeString() + ')' : '') : '';
  }

  function projectJson() {
    return JSON.stringify({ manuscribe: 1, savedAt: new Date().toISOString(), project: App.project }, null, 1);
  }
  function baseName() {
    const m = App.project.meta;
    return (m.siglum || m.title || 'transcription').replace(/[^\wÀ-ɏऀ-ॿ.-]+/g, '_');
  }

  // Ctrl+S: write the project to a file (re-using the same file in Chromium browsers)
  App.saveToFile = async function () {
    if (!App.project) return;
    App.flush();
    const json = projectJson();
    if (window.showSaveFilePicker) {
      try {
        if (!App.fileHandle) {
          App.fileHandle = await window.showSaveFilePicker({ suggestedName: baseName() + '.manuscribe.json', types: [{ description: 'Manuscribe project', accept: { 'application/json': ['.json'] } }] });
        }
        const w = await App.fileHandle.createWritable();
        await w.write(json);
        await w.close();
        U.toast('Backup saved to ' + App.fileHandle.name, 'ok');
        if (ME.Safety) ME.Safety.savedOutside();
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
        App.fileHandle = null;
      }
    }
    U.download(baseName() + '-' + new Date().toISOString().slice(0, 10) + '.manuscribe.json', json, 'application/json');
    U.toast('Backup downloaded', 'ok');
    if (ME.Safety) ME.Safety.savedOutside();
  };

  /* ---------- start screen ---------- */

  App.showStart = async function () {
    if (App.project) App.flush();
    App.project = null;
    if (ME.CollateView && ME.CollateView.freeScans) ME.CollateView.freeScans();
    document.body.classList.add('no-project');
    ME.Edition.current = null;
    $('edition-view').hidden = true;
    $('start-home').hidden = false;
    ME.Edition.renderList();
    if (ME.Safety) ME.Safety.draw();
    const list = $('project-list');
    list.innerHTML = '';
    const projects = await Store.listProjects();
    if (!projects.length) {
      const moved = ME.Install && ME.Install.emptyHint();
      list.appendChild(U.el('div', { class: 'empty-list' }, U.el('p', null, 'No transcriptions yet.'), U.el('p', { class: 'help' }, 'Start a new one with a manuscript PDF, or import a project backup (.manuscribe.json).'), moved ? U.el('p', { class: 'help' }, moved) : null));
    }
    for (const p of projects) {
      Model.upgrade(p);
      const labels = Object.keys(p.pages).filter((l) => Model.pageHasContent(p.pages[l]));
      list.appendChild(U.el('div', { class: 'project-card', onclick: () => App.open(p.id) },
        U.el('div', { class: 'pc-main' },
          U.el('div', { class: 'pc-title' }, p.meta.title || 'Untitled', p.meta.siglum ? U.el('span', { class: 'pc-siglum' }, p.meta.siglum) : null),
          U.el('div', { class: 'pc-meta' }, Model.LAYOUTS[p.layout.type].label + ' · ' + labels.length + ' folio side(s) transcribed' + (p.pdf ? ' · ' + (p.pdf.pages || '?') + ' PDF pages' : '') + ' · ' + U.timeAgo(p.modified))),
        U.el('div', { class: 'pc-actions' },
          U.el('button', { class: 'btn small ghost', title: 'Download a backup of this project', onclick: (e) => { e.stopPropagation(); U.download((p.meta.siglum || p.meta.title || 'project').replace(/\W+/g, '_') + '.manuscribe.json', JSON.stringify({ lipikara: 1, project: p }, null, 1), 'application/json'); } }, 'Backup'),
          U.el('button', { class: 'btn small danger-ghost', title: 'Delete this project from the browser', onclick: async (e) => {
            e.stopPropagation();
            if (await UI.confirm('Delete “' + (p.meta.title || 'Untitled') + '” and its stored PDF from this browser? This cannot be undone. (Download a backup first if unsure.)', { ok: 'Delete', danger: true })) {
              await Store.deleteProject(p.id);
              if (localStorage.getItem('lipikara.last') === p.id) localStorage.removeItem('lipikara.last');
              App.showStart();
            }
          } }, 'Delete'))));
    }
  };

  /* ---------- new project ---------- */

  function layoutCards(current, onPick) {
    const wrap = U.el('div', { class: 'layout-cards' });
    for (const [k, L] of Object.entries(Model.LAYOUTS)) {
      const card = U.el('button', { type: 'button', class: 'layout-card' + (k === current ? ' sel' : ''), dataset: { k }, onclick: () => { U.$$('.layout-card', wrap).forEach((c) => c.classList.toggle('sel', c === card)); onPick(k); } },
        U.el('div', { class: 'lc-diagram lc-' + k }, U.el('i', { class: 'd-top' }), U.el('i', { class: 'd-left' }), U.el('i', { class: 'd-main' }), U.el('i', { class: 'd-right' }), U.el('i', { class: 'd-bottom' })),
        U.el('div', { class: 'lc-name' }, L.label), U.el('div', { class: 'lc-desc' }, L.desc));
      wrap.appendChild(card);
    }
    return wrap;
  }

  function linesInputs(type, values) {
    const wrap = U.el('div', { class: 'lines-inputs' });
    const inputs = {};
    const draw = (t) => {
      wrap.innerHTML = '';
      for (const b of Model.LAYOUTS[t].boxes) {
        if (b === 'gloss') continue;
        const inp = inputs[b] || (inputs[b] = U.el('input', { type: 'number', min: '1', max: '80', value: values[b] || Model.DEFAULT_LINES[b] }));
        wrap.appendChild(U.el('label', { class: 'field small' }, U.el('span', null, (t === 'interlinear' ? 'Lines of text' : Model.boxLabel(t, b) + (['top', 'bottom', 'left', 'right'].includes(b) && !Model.LAYOUTS[t].labels ? ' block' : ''))), inp));
      }
    };
    draw(type);
    return { el: wrap, draw, values: () => { const o = {}; for (const [b, i] of Object.entries(inputs)) o[b] = Math.max(1, parseInt(i.value, 10) || 1); return o; } };
  }

  /* The language of a transcription and the script it is typed in, as two lists of names. -> {el, value(): {language,
     textLang, script}} textLang: the tag of the transcription (sa-Deva, sa-Latn, ar, grc…); script: the manuscript's
     (sa-Deva), the script of the language when the transcription is a transliteration. */
  const KEEP_SCRIPT = new Set(['sa', 'pra', 'pi']); // tags written with their script, as sa-Deva, sa-Latn
  function languageInputs() {
    const Langs = ME.Langs, langName = Langs.langName, scriptName = Langs.scriptName, scriptOf = Langs.ownScript;
    let last = {};
    try { last = JSON.parse(localStorage.getItem('manuscribe.newLang') || '{}'); } catch (e) { /* none */ }
    // every language of ISO 639, Sanskrit first; a code not listed is typed in the field beside
    const lang = U.el('select', null, Langs.langOptions('Other: a language code…'));
    const other = U.el('input', { type: 'text', placeholder: 'e.g. sd, kok, ps', style: { maxWidth: '9em' }, hidden: true, title: 'A language code (ISO 639), as on Wikipedia’s page for the language' });
    const script = U.el('select');
    // the scripts one can type in: those Unicode encodes (FontLib has a font for each), the Han ones by their language
    const typeable = new Set(Object.keys((ME.FontLib && ME.FontLib.SCRIPTS) || {}).filter((c) => !/^(Hani|Hira|Kana|Bopo|Hang)$/.test(c)).concat(['Jpan', 'Hans', 'Hant', 'Kore']));
    const code = () => (lang.value || other.value.trim().toLowerCase());
    const fill = (want) => {
      const own = scriptOf(code());
      const first = [own].concat(own === 'Latn' ? [] : ['Latn']).concat(own === 'Deva' ? [] : ['Deva']).filter((x, i, a) => a.indexOf(x) === i);
      script.innerHTML = '';
      for (const c of first) script.appendChild(U.el('option', { value: c }, c === own ? scriptName(c) + ' (as the manuscript)' : c === 'Latn' ? 'Latin: a transliteration, as IAST' : scriptName(c)));
      script.appendChild(U.el('optgroup', { label: 'Another script' }, Langs.scriptsFor(code()).filter((c) => typeable.has(c) && !first.includes(c)).map((c) => U.el('option', { value: c }, scriptName(c)))));
      script.value = want && [...script.options].some((o) => o.value === want) ? want : own;
    };
    lang.value = last.lang && Langs.langName(last.lang) !== last.lang ? last.lang : last.lang ? '' : Langs.FIRST;
    if (!lang.value && last.lang) { other.hidden = false; other.value = last.lang; }
    fill(last.script);
    lang.addEventListener('change', () => { other.hidden = !!lang.value; if (!lang.value) other.focus(); fill(); });
    other.addEventListener('change', () => fill());
    const el = U.el('div', { class: 'row2' },
      U.el('label', { class: 'field' }, U.el('span', null, 'Language of the text'), U.el('span', { class: 'lang-pick' }, lang, other)),
      U.el('label', { class: 'field' }, U.el('span', null, 'You will type in'), script));
    const value = () => {
      const l = code() || 'und', sc = script.value, own = scriptOf(l);
      try { localStorage.setItem('manuscribe.newLang', JSON.stringify({ lang: l, script: sc })); } catch (e) { /* this time only */ }
      return {
        language: lang.value ? langName(l) : l,
        textLang: KEEP_SCRIPT.has(l) || sc !== own ? l + '-' + sc : l,
        script: l + '-' + (sc === 'Latn' && own !== 'Latn' ? own : sc),
      };
    };
    return { el, value, help: U.el('p', { class: 'help' }, 'Manuscribe fetches only the font this script needs, once, and keeps it in this browser. Both can be changed later, in the side panel under Manuscript.') };
  }

  App.languageInputs = languageInputs;

  App.newProject = async function (opts) {
    let file = null;
    let type = 'linear';
    const fileInput = U.el('input', { type: 'file', accept: 'application/pdf,.pdf', class: 'file-input' });
    const fileName = U.el('span', { class: 'file-name' }, 'No file chosen');
    const pickBtn = U.el('button', { type: 'button', class: 'btn', onclick: () => fileInput.click() }, 'Choose manuscript PDF…');
    fileInput.addEventListener('change', () => {
      file = fileInput.files[0] || null;
      fileName.textContent = file ? file.name + ' (' + (file.size / 1048576).toFixed(1) + ' MB)' : 'No file chosen';
      if (file && !title.value) title.value = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
    });
    let xmlFile = null;
    const xmlInput = U.el('input', { type: 'file', accept: '.xml,.txt,application/xml,text/xml,text/plain', class: 'file-input' });
    const xmlName = U.el('span', { class: 'file-name' }, 'None — I will type the transcription');
    const xmlBtn = U.el('button', { type: 'button', class: 'btn', onclick: () => xmlInput.click() }, 'Choose XML…');
    xmlInput.addEventListener('change', () => {
      xmlFile = xmlInput.files[0] || null;
      xmlName.textContent = xmlFile ? xmlFile.name : 'None — I will type the transcription';
    });
    // opened with a transcription in XML
    if (opts && opts.xml) { xmlFile = opts.xml; setTimeout(() => { xmlName.textContent = xmlFile.name; }, 0); }
    const title = U.el('input', { type: 'text', placeholder: 'e.g. Haimanāmamālā with ṭīkā' });
    const siglum = U.el('input', { type: 'text', placeholder: 'e.g. P1', style: { maxWidth: '8em' } });
    const language = languageInputs();
    const lines = linesInputs(type, {});
    const perLine = U.el('input', { type: 'number', min: '5', max: '400', value: '65', style: { maxWidth: '6em' } });
    const cards = layoutCards(type, (k) => { type = k; lines.draw(k); });
    const firstPage = U.el('input', { type: 'number', min: '1', value: '1' });
    const startNo = U.el('input', { type: 'number', min: '0', value: '1' });
    const startSide = U.el('select', null, U.el('option', { value: 'r' }, 'recto (r)'), U.el('option', { value: 'v' }, 'verso (v)'), U.el('option', { value: 'p' }, 'neither: each side has its own page number'));
    const sides = U.el('select', null, U.el('option', { value: '1' }, 'one folio side'), U.el('option', { value: '2' }, 'two folio sides (upper & lower half)'),
      U.el('option', { value: '2lr' }, 'two folio sides side by side (an opening: left, then right)'), U.el('option', { value: '2rl' }, 'two folio sides side by side, read from the right (right, then left)'));
    const missing = U.el('input', { type: 'text', placeholder: 'e.g. 7, 12-14, 20v' });
    const numberLabel = U.el('span', null, 'is folio number');
    const numberingHelp = U.el('p', { class: 'help' });
    const explainNumbering = () => {
      const byPage = startSide.value === 'p';
      numberLabel.textContent = byPage ? 'is page number' : 'is folio number';
      missing.placeholder = byPage ? 'e.g. 7, 12-14' : 'e.g. 7, 12-14, 20v';
      numberingHelp.textContent = byPage
        ? 'Following sides are numbered 1, 2, 3…, one number for each side, as when a manuscript writes a number on every side. Missing pages are skipped. Any side can be renamed later (Folio tab).'
        : 'Following sides are numbered 1r, 1v, 2r, 2v…, skipping the missing folios. If the manuscript gives each side its own number, choose “neither” under side. Any side can be renamed later (Folio tab).';
    };
    startSide.addEventListener('change', explainNumbering);
    explainNumbering();
    const err = U.el('div', { class: 'field-error' });
    const body = U.el('div', { class: 'new-project' },
      U.el('section', null, U.el('h3', null, '1 · Manuscript PDF'), U.el('div', { class: 'file-row' }, pickBtn, fileName, fileInput),
        U.el('p', { class: 'help' }, 'The PDF stays on this computer; it is stored in the browser so you do not have to select it again.'),
        U.el('div', { class: 'file-row' }, xmlBtn, xmlName, xmlInput),
        U.el('p', { class: 'help' }, 'Optional: a transcription you already have, as XML, to add markup to. <pb n="0005_1"> is folio 5, first side; <pb n="0005_2"> its back side.')),
      U.el('section', null, U.el('h3', null, '2 · Text'), U.el('div', { class: 'row2' },
        U.el('label', { class: 'field' }, U.el('span', null, 'Title of the text'), title),
        U.el('label', { class: 'field' }, U.el('span', null, 'Siglum of this witness'), siglum)),
        language.el, language.help),
      U.el('section', null, U.el('h3', null, '3 · Layout of the folios'), cards,
        U.el('div', { class: 'opt-title' }, 'Usual number of lines per folio side'), lines.el,
        U.el('p', { class: 'help' }, 'Individual folios can differ — you can change the number of lines on any folio while typing.'),
        U.el('label', { class: 'field small' }, U.el('span', null, 'Usual number of letters (akṣaras) in a line'), perLine),
        U.el('p', { class: 'help' }, 'So that the scan can follow the letter you are typing, on a phone above all. A rough figure will do: Manuscribe learns the real one from the lines you type.')),
      U.el('section', null, U.el('h3', null, '4 · Folio numbering'), U.el('div', { class: 'row4' },
        U.el('label', { class: 'field' }, U.el('span', null, 'First PDF page with text'), firstPage),
        U.el('label', { class: 'field' }, numberLabel, startNo),
        U.el('label', { class: 'field' }, U.el('span', null, 'side'), startSide),
        U.el('label', { class: 'field' }, U.el('span', null, 'Each PDF page shows'), sides)),
        U.el('label', { class: 'field' }, U.el('span', null, 'Folios missing from the manuscript (optional)'), missing),
        numberingHelp),
      err);
    const ok = await UI.modal({
      title: 'New transcription', body, wide: true,
      buttons: [{ label: 'Cancel', kind: 'ghost', value: null }, {
        label: 'Create', kind: 'primary', value: true,
        validate: () => {
          if (!file) { err.textContent = 'Please choose the manuscript PDF.'; return false; }
          const bad = Model.parseMissing(missing.value, startSide.value === 'p').bad;
          if (bad.length) { err.textContent = 'Missing ' + (startSide.value === 'p' ? 'pages' : 'folios') + ': “' + bad[0] + '” is not understood. Write e.g. ' + (startSide.value === 'p' ? '7, 12-14' : '7, 12-14, 20v'); return false; }
          return true;
        },
      }],
    });
    if (!ok) return;
    const p = Model.newProject({
      meta: Object.assign({ title: title.value.trim(), siglum: siglum.value.trim() }, language.value()),
      layoutType: type, lines: lines.values(), lettersPerLine: +perLine.value || 65,
      folios: { firstPage: Math.max(1, +firstPage.value || 1), startNo: Math.max(0, +startNo.value || 0), startSide: startSide.value, sidesPerPage: sides.value === '1' ? 1 : 2, halves: sides.value.slice(1) || 'tb', missing: missing.value.trim() },
      pdf: { name: file.name, bytes: file.size },
    });
    try {
      const info = await PdfView.load(file);
      p.pdf.pages = info.pages;
      p.pdf.size = { width: info.width, height: info.height };
    } catch (e) {
      U.toast('Could not read this PDF: ' + e.message, 'err', 6000);
      return;
    }
    await Store.putProject(p);
    const stored = await Store.putPdf(p.id, file);
    if (!stored) U.toast('The PDF could not be stored in the browser; you will need to select it again next time', 'warn', 6000);
    await App.open(p.id, { pdfAlreadyLoaded: true });
    // crop to the leaf straight away if it can be found on the scan
    await App.pdfShown;
    for (let k = 0; k < 20 && !document.querySelector('.pdf-stage canvas'); k++) await new Promise((r) => setTimeout(r, 200));
    const leaf = PdfView.detectLeaf();
    if (leaf) {
      Model.setRegions(App.project, entry(), { leaf, boxes: {} }, 'all');
      App.changed();
      rerender();
    }
    if (xmlFile) await App.importXml(xmlFile, { fresh: true });
    // a manuscript to type from scratch: read it all with the recognition models?
    if (!xmlFile && ME.RecogView) { setTimeout(() => ME.RecogView.offerWhole(), 300); return; }
    setTimeout(async () => {
      if (await UI.confirm('To make the typing area match the manuscript exactly, draw rectangles around the leaf and the text blocks on the PDF. You can do this now or later (Folio tab → Calibrate).', { title: 'Calibrate the layout?', ok: 'Calibrate now' })) App.calibrate();
    }, 300);
  };

  /* ---------- a transcription that exists already ---------- */

  App.pickXml = function () {
    const inp = U.el('input', { type: 'file', accept: '.xml,.txt,application/xml,text/xml,text/plain' });
    inp.addEventListener('change', () => { if (inp.files[0]) App.importXml(inp.files[0]); });
    inp.click();
  };

  App.importXml = async function (file, opts) {
    const p = App.project;
    App.flush();
    let res, src;
    try {
      src = await file.text();
      res = Importer.parse(src, {});
    } catch (e) {
      U.toast('Could not read ' + file.name + ': ' + e.message, 'err', 6000);
      return;
    }
    if (!res.lines.length) { U.toast('No transcription found in ' + file.name, 'warn', 5000); return; }
    const problems = Importer.tagProblems(src);
    if (problems.length) {
      const shown = problems.slice(0, 20).map((x) => (x.found ? 'Line ' + x.line + ': </' + x.found + '> closes <' + x.open + '> from line ' + x.openLine : 'Line ' + x.openLine + ': <' + x.open + '> is never closed')).join('\n');
      await UI.modal({
        title: 'This file was not imported',
        body: U.el('div', null,
          U.el('p', { class: 'confirm-text' }, file.name + ' has ' + problems.length + ' mismatched tag(s). Reading past them would run the text together, so nothing has been changed. Please correct the file and import it again.'),
          U.el('pre', { class: 'bulk-preview' }, shown + (problems.length > 20 ? '\n… and ' + (problems.length - 20) + ' more' : ''))),
        buttons: [{ label: 'OK', kind: 'primary', value: null }],
      });
      return;
    }
    const labels = Array.from(new Set(res.pages));
    const overwritten = labels.filter((l) => Model.pageHasContent(p.pages[l]));
    if (!(opts && opts.fresh) && overwritten.length) {
      // shows what would be lost, since an older file looks just like a newer one
      const trial = U.clone(p);
      Importer.apply(trial, Importer.parse(src, {}), entry().label);
      const changed = Importer.changedLines(p, trial, labels);
      if (changed.length) {
        const shown = changed.slice(0, 12).map((c) => c.label + ' · ' + Model.BOX_LABEL[c.box].toLowerCase() + ' · line ' + (c.i + 1) + '\n  now:  ' + (c.from || '(empty)') + '\n  file: ' + (c.to || '(empty)')).join('\n');
        const go = await UI.modal({
          title: 'Replace these folio sides?',
          body: U.el('div', null,
            U.el('p', { class: 'confirm-text' }, changed.length + ' line(s) on ' + overwritten.length + ' folio side(s) would change. Check that ' + file.name + ' is your latest file: an older one would undo later work.'),
            U.el('pre', { class: 'bulk-preview' }, shown + (changed.length > 12 ? '\n… and ' + (changed.length - 12) + ' more' : '')),
            U.el('p', { class: 'help' }, 'The present state is kept first as an automatic backup (Manuscript tab → Restore an automatic backup).')),
          buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Replace', value: true, kind: 'danger' }],
        });
        if (!go) return;
        await Store.backupNow(p);
      }
    }
    // the folio sides the file says nothing about are given one state, the lowest (text from OCR) unless another is
    // chosen; those it does say keep their own
    let level = '';
    const blank = Importer.unmarked(res, entry().label);
    if (blank.length) {
      const all = new Set(res.lines.map((l) => l.page || entry().label)).size, said = all - blank.length;
      const choice = Model.levelOptions(Importer.proofLevels(p, res, !!(opts && opts.fresh)));
      const form = UI.form([{ n: 'level', label: 'How far has their text got?', type: 'select', options: choice.map((o) => o.value), labels: choice.map((o) => o.label),
        help: 'The lowest is given unless you choose another: text recognised by a program, not yet read. Any folio side\u2019s state is changed later in the status bar, at the foot of the typing area.' }], { level: 'ocr' });
      const picked = await UI.modal({
        title: 'How far has this transcription got?',
        body: U.el('div', null,
          U.el('p', { class: 'confirm-text' }, said
            ? blank.length + ' of the ' + all + ' folio sides in ' + file.name + (blank.length === 1 ? ' does not say how far its' : ' do not say how far their') + ' text has got. The other ' + (said === 1 ? 'one keeps its' : said + ' keep their') + ' own state.'
            : file.name + ' does not say how far its text has got. ' + (all === 1 ? 'Its one folio side' : 'Its ' + all + ' folio sides') + ' will be given the state chosen here.'),
          form.el),
        buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'Import', kind: 'primary', value: () => form.values().level }],
      });
      if (picked === null) return;
      level = picked;
    }
    const rep = Importer.apply(p, res, entry().label, { fresh: !!(opts && opts.fresh), level });
    App.entries = Model.entries(p);
    App.changed();
    const first = App.entries.findIndex((e) => e.label === rep.folios[0]);
    await App.go(first < 0 ? App.idx : first, { noFocus: true });
    $('proj-title').textContent = (p.meta.title || 'Untitled') + (p.meta.siglum ? '  ·  ' + p.meta.siglum : '');
    if (!rep.unmapped.length && !rep.warnings.length) { U.toast('Imported ' + rep.folios.length + ' folio side(s), ' + rep.lines + ' lines from ' + file.name, 'ok', 4500); return; }
    await UI.modal({
      title: 'Transcription imported',
      body: U.el('div', null,
        U.el('p', null, rep.folios.length + ' folio side(s), ' + rep.lines + ' lines from ' + file.name + '.'),
        rep.unmapped.length ? U.el('p', { class: 'help' }, rep.unmapped.length + ' of them have no PDF page with the present numbering (' + rep.unmapped.slice(0, 8).join(', ') + (rep.unmapped.length > 8 ? ' …' : '') + '). Check the folio numbering and the missing folios in the Manuscript tab.') : null,
        rep.warnings.length ? U.el('pre', { class: 'bulk-preview' }, rep.warnings.join('\n')) : null),
      buttons: [{ label: 'OK', kind: 'primary', value: null }],
    });
  };

  App.importProject = function () {
    const inp = U.el('input', { type: 'file', accept: '.json,application/json' });
    inp.addEventListener('change', () => { if (inp.files[0]) App.importProjectFile(inp.files[0]); });
    inp.click();
  };
  App.importProjectFile = async function (f) {
    {
      try {
        const data = JSON.parse(await f.text());
        const p = Model.upgrade(data.project || data);
        if (!p.id || !p.pages) throw new Error('not a Manuscribe project file');
        const existing = await Store.getProject(p.id);
        if (existing) {
          const choice = await UI.modal({
            title: 'Project already exists',
            body: U.el('p', null, '“' + (existing.meta.title || 'Untitled') + '” is already in this browser (last changed ' + U.timeAgo(existing.modified) + '). The file was saved ' + U.timeAgo(p.modified) + '.'),
            buttons: [{ label: 'Cancel', kind: 'ghost', value: null }, { label: 'Import as a copy', value: 'copy' }, { label: 'Replace', kind: 'danger', value: 'replace' }],
          });
          if (!choice) return;
          if (choice === 'copy') { p.id = U.uid('ms'); p.meta.title = (p.meta.title || 'Untitled') + ' (copy)'; }
          else { const pdf = await Store.getPdf(existing.id); if (pdf) await Store.putPdf(p.id, pdf); }
        }
        await Store.putProject(p);
        await App.open(p.id);
      } catch (e) {
        U.toast('Could not import: ' + e.message, 'err', 5000);
      }
    }
  };

  /* ---------- opening ---------- */

  App.open = async function (id, opts) {
    // the project open until now saved first: a change may be waiting (recognition's, for its minute)
    if (App.project && App.project.id !== id) App.flush();
    const raw = await Store.getProject(id);
    if (!raw) { U.toast('Project not found', 'err'); return App.showStart(); }
    const p = Model.upgrade(raw);
    App.project = p;
    App.fileHandle = null;
    // the page sizes are this PDF's, not the last project's (a page laid out with another's size was not drawn again)
    App.pageSizes = {};
    if (ME.CollateView && ME.CollateView.freeScans) ME.CollateView.freeScans();
    TEI.setUnanchored(p.settings.noAnchorIds);
    ME.Features.setContext([p.meta.textLang || 'sa-Latn']);
    screenFonts(textOfPages(p, 60000));
    localStorage.setItem('lipikara.last', id);
    document.body.classList.remove('no-project');
    $('btn-edition').hidden = !ME.Edition.current;
    $('proj-title').textContent = (p.meta.title || 'Untitled') + (p.meta.siglum ? '  ·  ' + p.meta.siglum : '');
    document.title = (p.meta.title || 'Untitled') + ' — Manuscribe';
    Commands.buildToolbar($('toolbar'));
    applyUiState();
    if (!(opts && opts.pdfAlreadyLoaded)) {
      PdfView.unload();
      const blob = await Store.getPdf(id);
      if (blob) {
        try { await loadPdfInfo(blob); } catch (e) { U.toast('Could not open the stored PDF: ' + e.message, 'err'); showPdfMissing(); }
      } else showPdfMissing();
    }
    App.entries = Model.entries(p);
    let idx = App.entries.findIndex((e) => e.label === p.ui.current);
    if (idx < 0) idx = Math.min(Math.max(0, App.entries.findIndex((e) => e.pdfPage === p.folios.firstPage)), Math.max(0, App.entries.length - 1));
    if (!App.entries.length) {
      // no PDF known: offer a single placeholder folio so typing is still possible
      p.pdf = p.pdf || { name: '', pages: 1 };
      p.pdf.pages = p.pdf.pages || 1;
      App.entries = Model.entries(p);
    }
    await App.go(idx, { noFocus: true });
    setSaveState('saved');
  };

  async function loadPdfInfo(blob) {
    const info = await PdfView.load(blob);
    const p = App.project;
    if (p.pdf && p.pdf.pages && p.pdf.pages !== info.pages) U.toast('This PDF has ' + info.pages + ' pages, the project expected ' + p.pdf.pages, 'warn', 5000);
    p.pdf = Object.assign({}, p.pdf || {}, { pages: info.pages, size: { width: info.width, height: info.height } });
    if (blob.name) p.pdf.name = blob.name;
  }

  function showPdfMissing() {
    const p = App.project;
    PdfView.showEmpty('');
    const btn = U.el('button', { class: 'btn primary', onclick: () => App.pickPdf() }, 'Select the PDF…');
    const box = U.el('div', { class: 'pdf-empty-inner' },
      U.el('p', null, 'The manuscript PDF is not available in this browser' + (p.pdf && p.pdf.name ? ' (expected “' + p.pdf.name + '”)' : '') + '.'),
      btn, U.el('p', { class: 'help' }, 'You can also drop the PDF file here.'));
    const host = U.$('.pdf-empty', $('pdf-view'));
    host.innerHTML = '';
    host.appendChild(box);
    host.hidden = false;
    U.$('.pdf-scroller', $('pdf-view')).hidden = true;
  }

  App.pickPdf = function () {
    const inp = U.el('input', { type: 'file', accept: 'application/pdf,.pdf' });
    inp.addEventListener('change', () => { if (inp.files[0]) App.replacePdf(inp.files[0]); });
    inp.click();
  };

  App.replacePdf = async function (file) {
    if (!App.project) return;
    if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) { U.toast('Please drop a PDF file', 'warn'); return; }
    try {
      await loadPdfInfo(file);
      await Store.putPdf(App.project.id, file);
      App.pageSizes = {};
      App.entries = Model.entries(App.project);
      App.changed();
      await App.go(Math.min(App.idx, App.entries.length - 1));
      U.toast('PDF loaded: ' + file.name, 'ok');
    } catch (e) {
      U.toast('Could not read this PDF: ' + e.message, 'err', 6000);
    }
  };

  /* ---------- navigation ---------- */

  App.go = async function (idx, opts) {
    const p = App.project;
    if (!p) return;
    const a = document.activeElement;
    const prevBox = Editor.current && Editor.current.box;
    if (a && a.classList && a.classList.contains('line')) { Editor.commit(a); a.blur(); }
    App.idx = U.clamp(idx, 0, App.entries.length - 1);
    const e = entry();
    p.ui.current = e.label;
    fillFolioSelect();
    const g = Model.geometry(p, e, App.pageSizes[e.pdfPage] || (p.pdf && p.pdf.size));
    App.pdfShown = PdfView.doc ? PdfView.show(e, g.leaf).catch((err) => console.warn(err)) : Promise.resolve();
    Editor.render(p, e, App.pageSizes[e.pdfPage] || (p.pdf && p.pdf.size), { keepMulti: !!(opts && opts.keepMulti) });
    if (ME.Narrow) ME.Narrow.fit();
    App.refreshHint(g, e);
    // once a folio side is calibrated, Calibrate is in the Folio tab; on a phone it stays at the scan's corner
    $('btn-calibrate').hidden = !!g.calibrated && !(g.regions && g.regions.from === 'recognition') && !!PdfView.doc && !(ME.Narrow && ME.Narrow.on());
    $('btn-recognise').hidden = !PdfView.doc || !ME.RecogView;
    PdfView.setGuide(null);
    App.refreshSidebar();
    updateStatus();
    App.changed(true);
    if (!(opts && opts.noFocus)) {
      const boxes = Model.LAYOUTS[g.type].boxes;
      Editor.focusLine(boxes.includes(prevBox) ? prevBox : 'main', 0, 'start');
    }
  };

  // To a place named by the tag summary: {label, box, stream, n}
  App.goPlace = async function (w) {
    const p = App.project;
    const idx = App.entries.findIndex((e) => e.label === w.label);
    if (idx < 0) { U.toast('Folio ' + w.label + ' is not in the present numbering', 'warn'); return; }
    await App.go(idx, { noFocus: true });
    const s = Model.LAYOUTS[Model.pageLayout(p, w.label)].streams.find((x) => x.key === w.stream);
    const box = w.box || (s ? s.boxes[0] : 'main');
    const n = Model.lineCount(p, w.label, box);
    for (let i = 0; i < n; i++) if (String(Model.lineNumber(p, w.label, box, i)) === String(w.n)) { Editor.focusLine(box, i, 'start'); return; }
    Editor.focusLine(box, 0, 'start');
  };

  App.step = function (d) {
    if (!App.project) return;
    const n = App.idx + d;
    if (n < 0 || n >= App.entries.length) { U.toast(d > 0 ? 'This is the last folio side' : 'This is the first folio side'); return; }
    App.go(n);
  };

  function onPageSize(e, size) {
    const prev = App.pageSizes[e.pdfPage];
    App.pageSizes[e.pdfPage] = size;
    if (e !== entry()) return;
    const cur = Editor.pageSize || {};
    if (!prev && cur.width && Math.abs(size.width / size.height - cur.width / cur.height) > 0.01) {
      const pos = Editor.current;
      const line = pos && Editor.lineEl(pos.box, pos.i);
      const off = line && document.activeElement === line ? Editor.caretOffset(line) : null;
      Editor.render(App.project, e, size);
      if (ME.Narrow) ME.Narrow.fit();
      if (pos && off !== null) Editor.focusLine(pos.box, pos.i, off);
    }
  }

  function fillFolioSelect() {
    const sel = $('sel-folio');
    sel.innerHTML = '';
    App.entries.forEach((e, i) => {
      const prog = Model.pageProgress(App.project, e.label);
      const mark = prog >= 0.999 ? '●' : prog > 0 ? '◐' : '○';
      const lw = Model.levelWords(App.project, e.label);
      sel.appendChild(U.el('option', { value: String(i), selected: i === App.idx }, mark + '  ' + e.label + (e.pdfPage ? '   ·  PDF p. ' + e.pdfPage + (e.half !== null ? (e.half ? ' (lower)' : ' (upper)') : '') : '   ·  not in PDF') + (lw ? '   ·  ' + lw.short : '')));
    });
    $('folio-count').textContent = (App.idx + 1) + ' / ' + App.entries.length;
    fillProofSelect();
  }

  // the status bar's selector of how far the text of this folio side has got (in the ⋯ menu, on a phone): not stated,
  // from OCR and not yet read, or proofread to a level set in Settings › Transcription
  function fillProofSelect() {
    const sel = $('sel-proof'), p = App.project, e = entry();
    if (!sel || !p || !e) return;
    const levels = Model.proofLevels(p), level = Model.levelOf(p, e.label), words = Model.levelWords(p, e.label);
    sel.innerHTML = '';
    sel.append(...Model.levelOptions(levels).map((o) => U.el('option', { value: o.value, selected: o.value === level }, o.label)));
    sel.classList.toggle('set', !!level);
    sel.title = (words ? words.long + '. ' : '') + 'How far the text of this folio side has got: not stated, text from OCR not yet read, or proofread to a level (the levels: Settings › Transcription)';
  }

  const updateProgress = U.debounce(() => {
    if (!App.project) return;
    const sel = $('sel-folio');
    const opt = sel.options[App.idx];
    const e = entry();
    if (opt && e) {
      const prog = Model.pageProgress(App.project, e.label);
      opt.textContent = (prog >= 0.999 ? '●' : prog > 0 ? '◐' : '○') + opt.textContent.slice(1);
    }
  }, 600);

  /* ---------- editor hooks ---------- */

  /* A place clicked on the scan (in the page's own fractions): the line of this folio side drawn there, as the guide
     marks it (its band, a quarter of a line higher and lower), the nearest where bands meet; the cursor goes into it at
     about the same place along its text, counted in akṣaras. -> {box, i} or null where no line is there */
  App.pickLine = function (x, y) {
    const p = App.project, e = entry();
    if (!p || !e || PdfView.calibrating || UI.isModalOpen()) return null;
    let best = null;
    for (const box of Model.LAYOUTS[Model.pageLayout(p, e.label)].boxes) {
      for (let i = 0, n = Model.lineCount(p, e.label, box); i < n; i++) {
        const r = Model.lineRect(p, e, box, i);
        if (!r) continue;
        // (a column: its band beside it, and the nearest across)
        const padY = r.vertical ? r[3] * 0.02 : r[3] * 0.25, padX = r.vertical ? r[2] * 0.25 : r[2] * 0.02;
        if (x < r[0] - padX || x > r[0] + r[2] + padX || y < r[1] - padY || y > r[1] + r[3] + padY) continue;
        const d = r.vertical ? Math.abs(x - (r[0] + r[2] / 2)) : Math.abs(y - (r[1] + r[3] / 2));
        if (!best || d < best.d) best = { box, i, r, d };
      }
    }
    if (!best) return null;
    const el = Editor.lineEl(best.box, best.i);
    let at = 0;
    if (el) {
      const text = Editor.unitText(el), f = U.clamp(best.r.vertical ? (y - best.r[1]) / best.r[3] : (x - best.r[0]) / best.r[2], 0, 1), ends = [0];
      for (let a = 0; a < text.length;) { a = Math.max(a + 1, Editor.nextAksaraEnd(text, a)); ends.push(a); }
      at = ends[Math.round(f * (ends.length - 1))];
    }
    Editor.focusLine(best.box, best.i, at);
    return { box: best.box, i: best.i };
  };

  // the guide drawn again for the line being typed (the way the lines run changed)
  App.refreshGuide = () => { if (App.project && Editor.current && entry()) onLineFocus(Editor.current); };

  function onLineFocus(pos) {
    // (an event of a folio closed meanwhile, as when going back to the start screen)
    if (!App.project) return;
    const e = entry();
    const rect = Model.lineRect(App.project, e, pos.box, pos.i);
    PdfView.setGuide(rect, App.project.settings.guide);
    updateStatus(pos);
  }

  /* Beside the side's level: how sure the recogniser was of the akṣara under the mouse, else of the one the cursor
     stands after, in a line it proposed and nobody has changed yet (HTR.confAt), and, where the language model changed
     the recogniser's reading there, what the recogniser read; hidden elsewhere. */
  let hoverConf = null;
  function showOcrConf() {
    const host = $('ocr-conf'), e = entry();
    if (!host) return;
    const hover = hoverConf && e && hoverConf.label === e.label ? hoverConf : null;
    const c = !App.project || !e || !ME.HTR ? null : hover || ME.HTR.confAtCaret(App.project, e.label);
    host.hidden = !c;
    host.textContent = '';
    if (!c) return;
    const pc = (v) => (c.band ? v + '–' + (v + 9) : String(v)) + ' %';
    host.append('OCR', U.el('span', { class: 'ak' }, c.aksara), pc(c.pct));
    const below = ME.HTR.doubtBelow();
    host.classList.toggle('low', below > 0 && c.pct < below);
    host.title = 'How sure the recogniser was of this akṣara' + (hover ? ' (under the mouse)' : ' (before the cursor)') + ': ' + pc(c.pct) + ', its least sure letter'
      + (c.band ? ' (read before the exact figure was kept: in tenths only)' : '') + '. Letter by letter: ' + c.letters.map(([l, v]) => (/[ऀ-ःऺ-ॏॢॣ]/.test(l) ? '◌' + l : l) + ' ' + pc(v)).join(' · ');
    host.classList.toggle('lm', !!c.lm);
    if (c.lm) {
      host.append(' · recogniser', U.el('span', { class: 'ak' }, c.lm.raw || '—'));
      host.title += '. The language model changed the recogniser’s reading here: the recogniser read ' + (c.lm.raw ? c.lm.raw : 'nothing') + ', the language model made it ' + (c.lm.lm || 'nothing') + ' (how Sanskrit runs, from the lexica texts and the transcribed manuscripts).';
    }
  }
  App.showOcrConf = showOcrConf;

  function onCaret(pos, stack) {
    if (!App.project) return;
    updateStatus(pos, stack);
    showOcrConf();
    const line = Editor.activeLine();
    if (line) PdfView.followX(ME.Follow.along(App.project, line, pos));
    if (App.project.ui.sidebarTab === 'tag') Commands.renderInspector($('tab-tag'), stack);
  }

  function updateStatus(pos, stack) {
    const p = App.project;
    if (!p) return;
    const e = entry();
    const parts = [U.el('b', null, 'Folio ' + e.label)];
    if (pos) {
      const type = Model.pageLayout(p, e.label);
      const n = Model.lineCount(p, e.label, pos.box);
      const stream = Model.streamOfBox(type, pos.box);
      parts.push(' · ' + Model.STREAMS[stream.key].label + (stream.boxes.length > 1 ? ' (' + Model.BOX_LABEL[pos.box].toLowerCase() + ')' : '') + ' · line ' + (pos.i + 1) + ' of ' + n);
    }
    if (stack && stack.length) {
      parts.push(U.el('span', { class: 'crumbs' }, stack.map((el) => {
        const a = JSON.parse(el.dataset.a || '{}');
        return U.el('span', { class: 'crumb' }, el.dataset.t === 'x-marker' ? a.type : '<' + el.dataset.t + '>');
      })));
    }
    const ak = Editor.insideAksara();
    if (ak) parts.push(U.el('span', { class: 'pending-status', title: 'The cursor stands inside an akṣara' }, '  ·  inside akṣara: ' + ak));
    if (Editor.multi) {
      const m = Editor.multi, from = m.a.label !== e.label ? m.a : m.f.label !== e.label ? m.f : null;
      parts.push(U.el('span', { class: 'pending-status' }, '  ·  ' + (from ? 'selection from folio ' + from.label + ' (' + Model.BOX_LABEL[from.box].toLowerCase() + ' line ' + (from.i + 1) + ')' : 'selection over several lines') + ' — press a tag shortcut'));
    }
    const pd = Editor.pending;
    if (pd) {
      parts.push(U.el('span', { class: 'pending-status' }, '  ·  ↦ tag starts at ' + pd.label + ', ' + Model.BOX_LABEL[pd.box].toLowerCase() + ' line ' + (pd.i + 1) + ' — put the cursor at its end and press the tag’s shortcut ',
        U.el('button', { title: 'Cancel (Esc)', onclick: () => { Editor.setPending(null); } }, '×')));
    }
    const host = $('status-pos');
    host.innerHTML = '';
    host.append(...parts);
    if (ME.Narrow && ME.Narrow.headLines) ME.Narrow.headLines(pos);
    const tl = p.settings.translit;
    const badge = $('translit-badge');
    badge.textContent = tl && tl !== 'off' ? Translit.SCHEMES[tl].short : 'Unicode';
    badge.classList.toggle('on', !!tl && tl !== 'off');
    badge.title = 'Typing: ' + Translit.SCHEMES[tl || 'off'].label + ' — click or ' + Commands.keyLabel('K') + ' to toggle';
  }

  App.toggleTranslit = function () {
    const s = App.project.settings;
    if (s.translit && s.translit !== 'off') { s.translitLast = s.translit; s.translit = 'off'; } else s.translit = s.translitLast || 'itrans-deva';
    App.changed(true);
    updateStatus(Editor.current);
    U.$$('.tl-badge').forEach((b) => { b.textContent = UI.translitBadge(); });
    U.toast('Typing: ' + Translit.SCHEMES[s.translit].label);
  };

  /* ---------- lines & layout ---------- */

  App.setLines = async function (box, n, scope, focus) {
    const p = App.project;
    const e = entry();
    if (n < 1 || n > 120) return;
    const b = box === 'gloss' ? 'main' : box;
    const pg = Model.page(p, e.label);
    const affected = [b];
    if (Model.LAYOUTS[Model.pageLayout(p, e.label)].gloss && b === 'main') affected.push('gloss');
    const lost = affected.some((x) => (pg.boxes[x] || []).slice(n).some(TEI.hasContent));
    if (lost && !(await UI.confirm('Lines after line ' + n + ' of the ' + Model.BOX_LABEL[b].toLowerCase() + ' block contain text, which will be deleted.', { ok: 'Delete those lines', danger: true }))) return;
    if (scope === 'default') {
      p.layout.lines[b] = n;
    } else {
      pg.lines = pg.lines || {};
      pg.lines[b] = n;
    }
    if (pg.linesFrom) delete pg.linesFrom[b];       // a count set here is the editor's, whatever recognition found
    for (const x of affected) if (pg.boxes[x] && pg.boxes[x].length > n) pg.boxes[x].length = n;
    App.changed();
    rerender(focus);
  };

  // Enter on the last line of a block: the block gets one more line on this folio.
  App.addLine = function (box) {
    const p = App.project;
    const b = box === 'gloss' ? 'main' : box;
    const n = Model.lineCount(p, entry().label, b);
    if (n >= 120) return;
    Editor.capture('command');
    const pg = Model.page(p, entry().label);
    pg.lines = Object.assign(pg.lines || {}, { [b]: n + 1 });
    App.changed();
    rerender({ box, i: n, offset: 'start' });
  };

  // Backspace in an empty added last line removes it again.
  App.removeLastLine = function (box) {
    const p = App.project;
    const b = box === 'gloss' ? 'main' : box;
    const pg = Model.page(p, entry().label);
    const n = Model.lineCount(p, entry().label, b);
    const boxes = Model.LAYOUTS[Model.pageLayout(p, entry().label)].gloss && b === 'main' ? ['main', 'gloss'] : [b];
    if (n <= 1 || boxes.some((x) => TEI.hasContent((pg.boxes[x] || [])[n - 1]))) return false;
    Editor.capture('command');
    pg.lines = Object.assign(pg.lines || {}, { [b]: n - 1 });
    for (const x of boxes) if (pg.boxes[x] && pg.boxes[x].length > n - 1) pg.boxes[x].length = n - 1;
    App.changed();
    rerender({ box, i: n - 2, offset: 'end' });
    return true;
  };

  // focus: {box, i, offset: number | 'start' | 'end'}; default keeps the current line and the place in it
  function rerender(focus) {
    const e = entry();
    if (!e) return; // nothing in view yet (a project opening, its folios not listed): the opening draws it
    const pos = focus || Editor.current;
    // the place in the line being typed, kept across the drawing: a font that comes in redraws the folio
    // (screenFonts), and without it the cursor went to the line's end, the status bar then reading its last akṣara
    const active = Editor.activeLine();
    const off = !focus && active && !active.classList.contains('mline') ? Editor.caretOffset(active) : null;
    const g = Model.geometry(App.project, e, App.pageSizes[e.pdfPage] || (App.project.pdf && App.project.pdf.size));
    screenFonts(folioText());
    if (PdfView.doc) App.pdfShown = PdfView.show(e, g.leaf);
    Editor.render(App.project, e, App.pageSizes[e.pdfPage] || (App.project.pdf && App.project.pdf.size));
    // the side's state in the status bar too: recognition marks a side OCR and then draws it again
    fillProofSelect();
    App.refreshHint(g, e);
    // once a folio side is calibrated, Calibrate is in the Folio tab; on a phone it stays at the scan's corner
    $('btn-calibrate').hidden = !!g.calibrated && !(g.regions && g.regions.from === 'recognition') && !!PdfView.doc && !(ME.Narrow && ME.Narrow.on());
    $('btn-recognise').hidden = !PdfView.doc || !ME.RecogView;
    App.refreshSidebar();
    if (ME.Narrow) ME.Narrow.fit();
    if (pos && g.lines[pos.box] && Editor.lineEl(pos.box, Math.min(pos.i, g.lines[pos.box] - 1))) {
      const at = pos.offset !== undefined ? pos.offset : off !== null && off !== undefined ? off : 'end';
      Editor.focusLine(pos.box, Math.min(pos.i, g.lines[pos.box] - 1), at);
    }
  }
  App.rerender = rerender;
  App.renderMsTab = () => renderMsTab();

  // Text kept in blocks a layout does not have (it is not lost, but hidden and not exported).
  function hiddenText(p, label, type) {
    const pg = p.pages[label];
    if (!pg) return false;
    const boxes = Model.LAYOUTS[type].boxes;
    return Object.entries(pg.boxes).some(([b, lines]) => !boxes.includes(b) && lines.some(TEI.hasContent));
  }

  App.setLayout = async function (type, scope) {
    const p = App.project;
    const e = entry();
    if (scope === 'page') {
      const pg = Model.page(p, e.label);
      if (hiddenText(p, e.label, type || p.layout.type) && !(await UI.confirm('This folio has text in blocks that the ' + Model.LAYOUTS[type || p.layout.type].label + ' layout does not have. That text is kept, but hidden and not exported until you switch back.', { ok: 'Change layout' }))) return App.refreshSidebar();
      if (type) pg.layout = type; else delete pg.layout;
    } else {
      const n = Object.keys(p.pages).filter((l) => !p.pages[l].layout && hiddenText(p, l, type)).length;
      if (n && !(await UI.confirm(n + ' folio side(s) have text in blocks that the ' + Model.LAYOUTS[type].label + ' layout does not have. That text is kept, but hidden and not exported until you switch back.', { ok: 'Change layout' }))) { $('sel-layout').value = p.layout.type; return; }
      p.layout.type = type;
    }
    App.changed();
    rerender();
  };

  /* The hint over the typing area. A folio side with no text yet is offered recognition, as the call to action, with
     the whole manuscript and calibrating beside it; a side with text but no blocks drawn or found, calibrating. */
  App.refreshHint = function (g, e) {
    const h = $('calib-hint'), p = App.project;
    const empty = !Model.pageHasContent(p.pages[e.label]);
    const ocr = !!(ME.RecogView && PdfView.doc && e.pdfPage);
    if (!PdfView.doc || (g.calibrated && !(empty && ocr))) { h.hidden = true; return; }
    h.innerHTML = '';
    const hide = U.el('button', { class: 'btn small ghost', onclick: () => { h.hidden = true; } }, 'Hide');
    const cal = U.el('button', { class: 'btn small', onclick: () => App.calibrate() }, '⌖ Calibrate…');
    if (empty && ocr) {
      h.append(U.el('span', null, 'No text on this folio side yet. '),
        U.el('button', { class: 'btn small primary', 'data-action': 'recognise-cta', onclick: () => ME.RecogView.recognise() }, '⚡ Recognise this side'), ' ',
        U.el('button', { class: 'btn small ghost', 'data-action': 'recognise-whole', onclick: () => ME.RecogView.recogniseWhole() }, 'The whole manuscript…'), ' ', cal, ' ', hide);
    } else {
      h.append(U.el('span', null, 'Not calibrated yet — the typing area uses a standard layout, and the line guide on the PDF is only a guess. '), cal, ' ', hide);
    }
    h.hidden = false;
  };

  /* ---------- calibration ---------- */

  App.calibrate = async function () {
    const p = App.project;
    const e = entry();
    if (!PdfView.doc || !e.pdfPage) { U.toast('Load the PDF first', 'warn'); return; }
    const type = Model.pageLayout(p, e.label);
    const boxes = Model.LAYOUTS[type].boxes.filter((b) => b !== 'gloss');
    const blockText = {
      main: type === 'linear' ? 'the block of text lines' : type === 'interlinear' ? 'the text block, including the interlinear commentary lines' : type === 'columns' ? 'the first column (the left one)' : type === 'glossed' ? 'the main text, its gloss between the lines included' : 'the central block of the main text',
      col2: 'the second column (the right one)',
      top: 'the top block of commentary', bottom: 'the bottom block of commentary', left: 'the left block of commentary', right: 'the right block of commentary',
    };
    const steps = [{ key: 'leaf', title: 'Leaf', color: Model.BOX_COLOR.leaf, label: 'Drag a rectangle around the leaf — the folio itself, without the scanner background or page header.', short: 'Draw a box round the leaf: the folio itself.' }]
      .concat(boxes.map((b) => ({ key: b, title: Model.boxLabel(type, b), color: Model.BOX_COLOR[b], lines: Model.lineCount(p, e.label, b), vertical: Model.vertical(p), short: 'Draw a box tightly round ' + blockText[b] + '; then the number of lines.', label: 'Drag a rectangle tightly around ' + blockText[b] + (Model.vertical(p) ? ' (the outer edge of its first column to the outer edge of its last)' : ' (top of its first line to bottom of its last line)') + ', then check the number of lines.' })));
    const reg = Model.regions(p, e);
    const existing = reg ? Object.assign({ leaf: reg.leaf }, reg.boxes || {}) : {};
    if (!existing.leaf) { const leaf = PdfView.detectLeaf(); if (leaf) existing.leaf = leaf; }
    const res = await PdfView.calibrate(steps, existing);
    if (!res) return;
    // drawnOn: the folio side the blocks were drawn on, kept when they are applied to every side: only on that side are
    // they the side's own (the segmenter learns from sides whose blocks were drawn on them, recogview.js)
    const regions = { leaf: res.rects.leaf || Model.defaultLeaf(e), boxes: {}, drawnOn: e.label };
    for (const b of boxes) if (res.rects[b]) regions.boxes[b] = res.rects[b];
    const scope = await UI.modal({
      title: 'Apply calibration to…',
      body: U.el('p', null, 'Manuscripts are usually scanned consistently, so one calibration normally fits every folio side. You can recalibrate single folios later.'),
      buttons: [{ label: 'This folio side only', value: 'page' }, { label: e.half !== null ? 'All ' + Model.halfName(e) + ' halves' : 'All folio sides', kind: 'primary', value: 'all' }],
    });
    Model.setRegions(p, e, regions, scope === 'page' ? 'page' : 'all');
    // line counts set while calibrating: the usual count for the manuscript, or for this folio only
    const pg = Model.page(p, e.label);
    for (const [b, n0] of Object.entries(res.lines || {})) {
      const sameBoxes = Model.LAYOUTS[type].gloss && b === 'main' ? ['main', 'gloss'] : [b];
      let last = 0;
      for (const x of sameBoxes) (pg.boxes[x] || []).forEach((l, k) => { if (TEI.hasContent(l)) last = Math.max(last, k + 1); });
      const n = Math.max(n0, last);
      if (n !== n0) U.toast(Model.BOX_LABEL[b] + ': kept ' + n + ' lines, because line ' + last + ' has text', 'warn', 4000);
      if (scope === 'page') pg.lines = Object.assign(pg.lines || {}, { [b]: n });
      else { p.layout.lines[b] = n; if (pg.lines) delete pg.lines[b]; }
      if (pg.linesFrom) delete pg.linesFrom[b];     // a count given here is the editor's, whatever recognition found
    }
    App.changed();
    rerender();
    U.toast('Calibrated. The typing area now follows the manuscript; a soft band on the PDF follows your line.', 'ok', 4500);
  };

  /* ---------- side panel ---------- */

  App.refreshSidebar = function () {
    const p = App.project;
    if (!p) return;
    const tab = p.ui.sidebarTab || 'tag';
    U.$$('.side-tab').forEach((t) => t.classList.toggle('sel', t.dataset.tab === tab));
    U.$$('.side-panel').forEach((t) => { t.hidden = t.id !== 'tab-' + tab; });
    if (tab === 'tag') Commands.renderInspector($('tab-tag'), Editor.tagStack());
    if (tab === 'folio') { renderFolioTab(); proposedPanel(); }
    if (tab === 'works') renderWorksTab();
    if (tab === 'ms') renderMsTab();
  };

  function renderFolioTab() {
    const p = App.project;
    const e = entry();
    const host = $('tab-folio');
    host.innerHTML = '';
    const pg = p.pages[e.label] || {};
    const type = Model.pageLayout(p, e.label);
    const ovKey = e.key;
    const labelInp = U.el('input', { type: 'text', value: e.label });
    const renameBtn = U.el('button', { class: 'btn small', onclick: async () => {
      const v = labelInp.value.trim();
      if (!v || v === e.label) return;
      if (App.entries.some((x) => x.label === v)) { U.toast('Folio ' + v + ' already exists', 'warn'); return; }
      if (e.orphan) { U.toast('This folio is not mapped to a PDF page', 'warn'); return; }
      if (p.pages[e.label]) { p.pages[v] = p.pages[e.label]; delete p.pages[e.label]; }
      p.folios.overrides[ovKey] = v;
      App.entries = Model.entries(p);
      App.changed();
      App.go(App.entries.findIndex((x) => x.label === v), { noFocus: true });
    } }, 'Rename');
    const layoutSel = U.el('select', { onchange: () => App.setLayout(layoutSel.value || null, 'page') },
      U.el('option', { value: '' }, 'Project default (' + Model.LAYOUTS[p.layout.type].label + ')'),
      Object.entries(Model.LAYOUTS).map(([k, L]) => U.el('option', { value: k, selected: pg.layout === k }, L.label)));
    const linesBox = U.el('div', { class: 'lines-inputs' });
    for (const b of Model.LAYOUTS[type].boxes) {
      if (b === 'gloss') continue;
      const n = Model.lineCount(p, e.label, b);
      const custom = pg.lines && pg.lines[b];
      const inp = U.el('input', { type: 'number', min: '1', max: '120', value: n, onchange: () => App.setLines(b, parseInt(inp.value, 10) || 1) });
      linesBox.appendChild(U.el('label', { class: 'field small' + (custom ? ' custom' : '') }, U.el('span', null, Model.BOX_LABEL[b]), inp));
    }
    const reg = Model.regions(p, e);
    const ownReg = !!pg.regions;
    host.append(...[
      U.el('h4', null, 'Folio side ' + e.label + (e.pdfPage ? ' · PDF page ' + e.pdfPage : '')),
      U.el('div', { class: 'inline-field' }, U.el('label', null, 'Label'), labelInp, renameBtn),
      U.el('p', { class: 'help' }, 'Rename to fix the numbering (e.g. a missing or doubled folio). Following folios are not renumbered.'),
      U.el('h4', null, 'Layout'), layoutSel,
      U.el('h4', null, 'Lines on this folio side'), linesBox,
      pg.lines ? U.el('button', { class: 'btn small ghost', onclick: () => { delete pg.lines; delete pg.linesFrom; App.changed(); rerender(); } }, 'Use the project defaults') : null,
      U.el('h4', null, 'Calibration'),
      U.el('p', { class: 'help' }, reg ? (ownReg ? 'This folio side has its own calibration.' : 'Calibrated (shared with other folio sides).') + ' The typing area copies the blocks drawn on the PDF.' : 'Not calibrated: the typing area uses a standard layout and the line guide on the PDF is only a guess.'),
      U.el('div', { class: 'btn-row' },
        U.el('button', { class: 'btn small primary', onclick: () => App.calibrate() }, reg ? 'Recalibrate…' : 'Calibrate…'),
        ownReg ? U.el('button', { class: 'btn small ghost', onclick: () => { delete pg.regions; App.changed(); rerender(); } }, 'Use shared calibration') : null),
      ...(ME.RecogView ? ME.RecogView.folioSection() : []),
      U.el('h4', null, 'Progress'),
      ...progressBars(p, e.label),
    ].filter(Boolean));
  }

  /* The Folio tab's progress: a bar of the lines with text, and one of the proofreading, a cell for each level of
     Settings › Transcription filled as far as the folio side has got (none for text from OCR, which the bar marks) */
  function progressBars(p, label) {
    const pct = Math.round(Model.pageProgress(p, label) * 100);
    const levels = Model.proofLevels(p), v = Model.levelOf(p, label), n = Model.proofOf(p, label), words = Model.levelWords(p, label);
    const cap = (name, right) => U.el('div', { class: 'bar-cap' }, U.el('span', null, name), U.el('span', null, right));
    return [
      cap('Lines with text', pct + '%'),
      U.el('div', { class: 'progress', title: pct + '% of the lines of this folio side have text' }, U.el('i', { style: { width: pct + '%' } })),
      cap('Proofreading', v === 'ocr' ? 'OCR' : n ? 'level ' + n + ' of ' + levels.length : 'not stated'),
      U.el('div', { class: 'progress steps' + (v === 'ocr' ? ' ocr' : ''), title: words ? words.long : 'Not stated' },
        (levels.length ? levels : ['']).map((d, i) => U.el('i', { class: i < n ? 'done' : '', title: d ? 'Level ' + (i + 1) + ': ' + d : null }))),
      U.el('p', { class: 'help' }, (words ? words.long : 'How far the text has got is not stated') + '. Set it in the status bar, at the foot of the typing area.'),
    ];
  }

  function renderWorksTab() {
    const p = App.project;
    const host = $('tab-works');
    host.innerHTML = '';
    const usage = Commands.workUsage();
    host.appendChild(U.el('p', { class: 'help' }, 'Works cited in this manuscript, most quoted first. When marking a quotation (' + Commands.keyLabel('Q') + ') you choose one of these; they are listed in the TEI header as <bibl>.'));
    for (const w of Commands.worksByUse()) {
      const t = U.el('input', { type: 'text', value: w.title, placeholder: 'Title', onchange: () => { w.title = t.value.trim(); App.changed(); Editor.refreshAll(); } });
      const a = U.el('input', { type: 'text', value: w.author, placeholder: 'Author', onchange: () => { w.author = a.value.trim(); App.changed(); } });
      const ab = U.el('input', { type: 'text', value: w.abbr || '', placeholder: 'Short label', onchange: () => { w.abbr = ab.value.trim(); App.changed(); Editor.refreshAll(); } });
      host.appendChild(U.el('div', { class: 'work-edit' }, t, U.el('div', { class: 'row2' }, a, ab),
        U.el('div', { class: 'work-foot' }, U.el('span', { class: 'help' }, (usage[w.id] || 0) + ' quotation(s) · id ' + w.id),
          U.el('button', { class: 'btn small danger-ghost', onclick: async () => {
            if (usage[w.id] && !(await UI.confirm('This work is quoted ' + usage[w.id] + ' time(s). Delete it anyway? The quotations stay, without a source.', { ok: 'Delete', danger: true }))) return;
            p.works = p.works.filter((x) => x !== w);
            App.changed();
            renderWorksTab();
            Editor.refreshAll();
          } }, 'Delete'))));
    }
    const nb = U.el('input', { type: 'text', placeholder: 'Short label (required), e.g. AK' });
    const nt = U.el('input', { type: 'text', placeholder: 'Work, e.g. Amarakośa' });
    const na = U.el('input', { type: 'text', placeholder: 'Author, e.g. Amarasiṃha' });
    const err = U.el('div', { class: 'field-error' });
    host.appendChild(U.el('div', { class: 'work-new' }, U.el('h4', null, 'Add a cited work'), nb, nt, na,
      U.el('p', { class: 'help' }, 'A short label and the work or the author are needed; a missing work or author is recorded as “Unknown”.'), err,
      U.el('button', { class: 'btn small primary', onclick: () => {
        const w = { abbr: nb.value, title: nt.value, author: na.value };
        const m = Commands.checkWork(w);
        if (m) { err.textContent = m; return; }
        Commands.addWork(w);
        renderWorksTab();
      } }, 'Add work')));
    host.appendChild(U.el('div', { class: 'work-new' }, U.el('h4', null, 'Import / export'),
      U.el('p', { class: 'help' }, 'A TSV file (tab-separated, e.g. saved from a spreadsheet) with the columns Short Label, Work, Author — one work per row. Use it to bring the list of cited works from an earlier transcription.'),
      U.el('div', { class: 'btn-row' },
        U.el('button', { class: 'btn small', onclick: () => importWorksTsv() }, 'Import TSV…'),
        p.works.length ? U.el('button', { class: 'btn small ghost', onclick: () => exportWorksTsv() }, 'Download as TSV') : null)));
  }

  // rows of: Short Label <tab> Work <tab> Author (a header row is recognised and skipped)
  function parseWorksTsv(text) {
    const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((l, k) => ({ line: k + 1, cells: l.split('\t').map((c) => c.trim()) }))
      .filter((r) => r.cells.some((c) => c));
    if (rows.length && /short|label|abbr/i.test(rows[0].cells[0] || '') && /work|title/i.test(rows[0].cells[1] || '')) rows.shift();
    return rows.map((r) => ({ line: r.line, abbr: r.cells[0] || '', title: r.cells[1] || '', author: r.cells[2] || '' }));
  }

  function importWorksTsv() {
    const inp = U.el('input', { type: 'file', accept: '.tsv,.txt,.tab,text/tab-separated-values,text/plain' });
    inp.addEventListener('change', async () => {
      const f = inp.files[0];
      if (!f) return;
      const rows = parseWorksTsv(await f.text());
      let added = 0;
      const skipped = [], invalid = [];
      for (const r of rows) {
        const m = Commands.checkWork(r);
        if (!m) { Commands.addWork(r, true); added++; } else if (/already used/.test(m)) skipped.push(r); else invalid.push('line ' + r.line + ': ' + m);
      }
      if (added) App.changed();
      App.refreshSidebar();
      if (!skipped.length && !invalid.length) { U.toast('Imported ' + added + ' cited work(s) from ' + f.name, 'ok'); return; }
      UI.modal({
        title: 'Cited works imported',
        body: U.el('div', null,
          U.el('p', null, added + ' work(s) added from ' + f.name + '.'),
          skipped.length ? U.el('p', { class: 'help' }, skipped.length + ' row(s) skipped because the short label is already in the list: ' + skipped.map((r) => r.abbr).join(', ')) : null,
          invalid.length ? U.el('div', null, U.el('p', { class: 'help' }, invalid.length + ' row(s) not imported:'), U.el('pre', { class: 'bulk-preview' }, invalid.join('\n'))) : null),
        buttons: [{ label: 'OK', kind: 'primary', value: null }],
      });
    });
    inp.click();
  }

  function exportWorksTsv() {
    const clean = (v) => String(v || '').replace(/[\t\r\n]+/g, ' ');
    const lines = ['Short Label\tWork\tAuthor'].concat(App.project.works.map((w) => [w.abbr, w.title, w.author].map(clean).join('\t')));
    U.download(baseName() + '-cited-works.tsv', lines.join('\n') + '\n', 'text/tab-separated-values');
  }

  const msOpen = new Set(['about']);
  /* The Manuscript tab's language and scripts: every language of ISO 639 and script of ISO 15924 in the fields'
     suggestions, Sanskrit and sa-Deva first; the scripts' tags follow the language chosen. The fields still take any
     text, so a value from an imported transcription, or a language without a code (Apabhraṃśa), stays as it is. */
  function langLists(host) {
    const L = ME.Langs, inp = (n) => host.querySelector('input[data-n="' + n + '"]');
    const language = inp('language'), script = inp('script'), textLang = inp('textLang');
    // (looked for in the form, which is not in the page yet)
    const fill = (input, opts) => { const dl = host.querySelector('datalist[id="' + input.getAttribute('list') + '"]'); if (dl) dl.replaceChildren(...opts.map(([value, label]) => U.el('option', { value, label }))); };
    fill(language, [[L.langName(L.FIRST), L.FIRST]].concat(L.languages().filter(([c]) => c !== L.FIRST).map(([c, n]) => [n, c])));
    const tags = () => {
      const c = L.codeOf(language.value) || L.codeOf(script.value) || L.codeOf(textLang.value) || L.FIRST, name = L.langName(c), own = L.ownScript(c);
      fill(script, L.scriptsFor(c).map((s) => [c + '-' + s, name + ' in ' + L.scriptName(s)]));
      fill(textLang, [[c + '-Latn', name + ', transliterated (as IAST)'], [c + '-' + own, name + ' in ' + L.scriptName(own)], [c, name]]
        .concat(L.scriptsFor(c).filter((s) => s !== 'Latn' && s !== own).map((s) => [c + '-' + s, name + ' in ' + L.scriptName(s)])));
    };
    tags();
    language.addEventListener('change', tags);
  }
  const DIRECTION_LABEL = { 'horizontal-tb': 'across, one line under another', 'vertical-rl': 'down, in columns from right to left', 'vertical-lr': 'down, in columns from left to right' };
  function renderMsTab() {
    const p = App.project;
    const host = $('tab-ms');
    host.innerHTML = '';
    const autoDirLabel = () => {
      const sc = (String(p.meta.script || '').match(/-([A-Z][a-z]{3})\b/) || [])[1];
      return 'As ' + (sc && ME.Langs ? ME.Langs.scriptName(sc) : 'the script') + ' is written: ' + DIRECTION_LABEL[Model.scriptDirection(p.meta.script)];
    };
    const autoDir = U.el('option', { value: '', selected: !p.layout.direction }, autoDirLabel());
    const f = UI.form([
      { n: 'title', label: 'Title of the text', type: 'text' },
      { n: 'author', label: 'Author', type: 'text' },
      { n: 'siglum', label: 'Siglum (used in the apparatus)', type: 'text' },
      { n: 'repository', label: 'Repository / library', type: 'text' },
      { n: 'settlement', label: 'Place', type: 'text' },
      { n: 'shelfmark', label: 'Accession / shelf number', type: 'text' },
      { n: 'scribe', label: 'Scribe', type: 'text' },
      { n: 'date', label: 'Date of copying', type: 'text', placeholder: 'e.g. VS 1745' },
      { n: 'material', label: 'Material', type: 'combo', options: ['paper', 'palm leaf', 'birch bark'] },
      { n: 'form', label: 'Form', type: 'select', options: ['pothi', 'codex', 'book'] },
      { n: 'language', label: 'Language of the text', type: 'combo', options: ['Sanskrit'], placeholder: 'Sanskrit' },
      { n: 'script', label: 'Script of the manuscript', type: 'combo', options: ['sa-Deva'], placeholder: 'sa-Deva', help: 'Language and script, as sa-Deva: Sanskrit in Devanagari. Written as textLang/@mainLang in the header.' },
      { n: 'textLang', label: 'Language and script of your transcription', type: 'combo', options: ['sa-Latn', 'sa-Deva', 'pra-Deva', 'hi', 'gu', 'ar', 'fa', 'ur', 'he', 'grc', 'la', 'en', 'ja', 'zh', 'bo', 'ta'], help: 'A language tag (BCP 47), as sa-Latn for Sanskrit in IAST (recommended for Saktumiva), sa-Deva for Sanskrit in Devanagari, ar for Arabic, ja for Japanese. It goes into the TEI as xml:lang, and tells the print edition how to set the text.' },
      { n: 'transcriber', label: 'Transcribed by', type: 'text' },
      { n: 'notes', label: 'Notes', type: 'textarea' },
    ], p.meta);
    langLists(f.el);
    f.el.addEventListener('change', () => {
      const dir0 = Model.direction(p);
      Object.assign(p.meta, f.values());
      // the lines' way follows the script unless the editor chose it
      autoDir.textContent = autoDirLabel();
      if (Model.direction(p) !== dir0) App.refreshGuide();
      screenFonts(folioText());
      $('proj-title').textContent = (p.meta.title || 'Untitled') + (p.meta.siglum ? '  ·  ' + p.meta.siglum : '');
      App.changed();
    });
    // defaults
    const lines = linesInputs(p.layout.type, p.layout.lines);
    lines.el.addEventListener('change', async () => {
      const v = lines.values();
      let kept = 0;
      for (const [b, n] of Object.entries(v)) {
        if (n === p.layout.lines[b]) continue;
        // folios with more written lines than the new default keep their own count
        for (const pg of Object.values(p.pages)) {
          if (pg.lines && pg.lines[b]) continue;
          const arr = pg.boxes[b] || [];
          if (arr.slice(n).some(TEI.hasContent)) { pg.lines = pg.lines || {}; pg.lines[b] = p.layout.lines[b]; kept++; }
          else if (arr.length > n) arr.length = n;
        }
        p.layout.lines[b] = n;
      }
      if (kept) U.toast(kept + ' folio side(s) with more lines keep their own line count', 'info', 4000);
      App.changed();
      rerender();
    });
    const perLineInput = U.el('input', { type: 'number', min: '5', max: '400', value: String(p.layout.lettersPerLine || 65), style: { maxWidth: '6em' } });
    perLineInput.addEventListener('change', () => { p.layout.lettersPerLine = Math.max(5, +perLineInput.value || 65); perLineInput.value = String(p.layout.lettersPerLine); App.changed(); });
    const fo = p.folios;
    const numbering = UI.form([
      { n: 'firstPage', label: 'First PDF page with text', type: 'number' },
      { n: 'startNo', label: Model.byPage(fo) ? 'is page number' : 'is folio number', type: 'number' },
      { n: 'startSide', label: 'side', type: 'select', options: ['r', 'v', 'p'], labels: ['recto', 'verso', 'neither: each side has its own page number'] },
      { n: 'sidesPerPage', label: 'Each PDF page shows', type: 'select', options: ['1', '2', '2lr', '2rl'], labels: ['one folio side', 'two folio sides (upper & lower half)', 'two folio sides side by side (an opening: left, then right)', 'two folio sides side by side, read from the right (right, then left)'] },
      { n: 'missing', label: Model.byPage(fo) ? 'Pages missing from the manuscript' : 'Folios missing from the manuscript', type: 'text', placeholder: Model.byPage(fo) ? 'e.g. 7, 12-14' : 'e.g. 7, 12-14, 20v', help: 'These numbers are skipped when the PDF pages are numbered, so that the pages after a gap keep their true numbers.' },
    ], { firstPage: fo.firstPage, startNo: fo.startNo, startSide: fo.startSide, sidesPerPage: fo.sidesPerPage === 2 && Model.splitOf(fo) !== 'tb' ? '2' + Model.splitOf(fo) : String(fo.sidesPerPage), missing: fo.missing || '' });
    numbering.el.addEventListener('change', async () => {
      const v = numbering.values();
      const next = { firstPage: Math.max(1, +v.firstPage || 1), startNo: Math.max(0, +v.startNo || 0), startSide: v.startSide, sidesPerPage: v.sidesPerPage === '1' ? 1 : 2, halves: v.sidesPerPage.slice(1) || 'tb', missing: v.missing };
      const bad = Model.parseMissing(v.missing, v.startSide === 'p').bad;
      if (bad.length) { U.toast('Missing ' + (v.startSide === 'p' ? 'pages' : 'folios') + ': “' + bad[0] + '” is not understood. Write e.g. ' + (v.startSide === 'p' ? '7, 12-14' : '7, 12-14, 20v'), 'warn', 5000); return; }
      const hasData = Object.values(p.pages).some(Model.pageHasContent);
      let follow = false;
      if (hasData) {
        const choice = await UI.modal({
          title: 'Change the numbering',
          body: U.el('p', { class: 'confirm-text' }, 'Your transcription is stored by folio or page number. Should each transcribed side keep its text beside the same PDF page, taking its new number? Or keep its present number, which then sits beside a different PDF page? Either way, a backup is made first.'),
          buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'Keep the numbers', value: 'numbers' }, { label: 'Keep beside the same PDF page', value: 'pages', kind: 'primary' }],
        });
        if (!choice) { renderMsTab(); return; }
        follow = choice === 'pages';
        await Store.backupNow(p);
      }
      const before = Model.entries(p);
      Object.assign(p.folios, next);
      if (follow) {
        // each side's text goes to the new number of its PDF page
        const after = new Map(Model.entries(p).filter((e) => !e.orphan).map((e) => [e.key, e.label]));
        const moved = {};
        const keep = Object.assign({}, p.pages);
        for (const e of before) {
          if (e.orphan || !after.has(e.key) || !keep[e.label]) continue;
          moved[after.get(e.key)] = keep[e.label];
          delete keep[e.label];
        }
        for (const [label, pg] of Object.entries(keep)) if (!moved[label]) moved[label] = pg;
        p.pages = moved;
      }
      App.entries = Model.entries(p);
      App.changed();
      App.go(Math.min(App.idx, App.entries.length - 1), { noFocus: true });
      renderMsTab();
    });
    const storageNote = U.el('p', { class: 'help' });
    Store.status().then((st) => {
      const used = st.usedMB === null ? '' : st.usedMB + ' MB of ' + st.quotaMB + ' MB used in this browser. ';
      storageNote.textContent = st.limited ? 'This browser only allows limited storage here, and the PDF is not kept: use Backup regularly.'
        : used + (st.persisted ? 'The browser has agreed to keep this data.' : 'The browser has not promised to keep this data and may clear it, so keep a backup file.');
    });
    // four folds, the first open; each stays as you leave it
    const fold = (key, title, ...body) => {
      // while text proposed by a program waits to be read, its sources are in view
      const waiting = key === 'bring' && ME.HTR && Object.values(p.pages).some((pg) => Object.values(pg.proposed || {}).some((l) => Object.values(l).some((x) => !x.accepted)));
      const d = U.el('details', { class: 'ms-fold', open: msOpen.has(key) || waiting || (key === 'bring' && (p.sources || []).length > 0) }, U.el('summary', null, title), ...body);
      d.addEventListener('toggle', () => { if (d.open) msOpen.add(key); else msOpen.delete(key); });
      return d;
    };
    const layoutSel = U.el('select', { 'aria-label': 'Default layout of the folios', onchange: () => App.setLayout(layoutSel.value, 'default') },
      Object.entries(Model.LAYOUTS).map(([k, L]) => U.el('option', { value: k, selected: k === p.layout.type }, L.label)));
    // how the lines run: as the script is written, unless chosen
    const dirSel = U.el('select', { 'aria-label': 'How the lines run', 'data-action': 'lines-run', onchange: () => {
      if (dirSel.value) p.layout.direction = dirSel.value; else delete p.layout.direction;
      App.changed();
      App.refreshGuide();
    } }, autoDir, Model.DIRECTIONS.map((d) => U.el('option', { value: d, selected: p.layout.direction === d }, DIRECTION_LABEL[d])));
    host.append(...[
      fold('about', 'About the manuscript', f.el),
      fold('folios', 'Folios and numbering',
        U.el('label', { class: 'field' }, U.el('span', null, 'Default layout'), layoutSel),
        U.el('label', { class: 'field' }, U.el('span', null, 'The lines run'), dirSel),
        U.el('p', { class: 'help' }, 'Lines that run down, in columns, are still typed one to a row; the guide on the scan, the line divisions of Calibrate and the lines recognition finds follow the columns.'),
        U.el('p', { class: 'help' }, Model.LAYOUTS[p.layout.type].desc + ' A folio side can have its own layout, in the Folio tab. Usual lines per folio side:'), lines.el,
        U.el('label', { class: 'field small' }, U.el('span', null, 'Usual letters (akṣaras) in a line'), perLineInput),
        U.el('p', { class: 'help' }, 'For the scan to follow the letter being typed. Manuscribe learns the real figure from the lines typed; this one serves until then.'),
        U.el('h4', null, 'Folio numbering'), numbering.el,
        U.el('h4', null, 'PDF'),
        U.el('p', { class: 'help' }, p.pdf && p.pdf.name ? p.pdf.name + ' · ' + (p.pdf.pages || '?') + ' pages' : 'No PDF'),
        U.el('button', { class: 'btn small', onclick: () => App.pickPdf() }, 'Replace PDF…')),
      fold('bring', 'Bring in text',
        U.el('p', { class: 'help' }, 'A transcription you already have, in XML, to add markup to it. <pb n="0005_1"> is folio 5, first side; <pb n="0005_2"> its back side. Line numbers in <lb n="…"> are kept; on a folio side without <lb> each carriage return starts a new line, and a line that does not end in a space continues its word on the next.'),
        U.el('button', { class: 'btn small', onclick: () => App.pickXml() }, 'Import transcription XML…'),
        U.el('p', { class: 'help' }, 'Or what handwriting or print recognition made (PAGE-XML, as from Transkribus, eScriptorium or Kraken; or ALTO), or the output of any other program, AI included, as plain text. It goes into empty lines only, marked as proposed: read and correct each line, then accept it with ' + Commands.keyLabel('Y') + '. Until then it is not collated. Manuscribe sends nothing to any AI service.'),
        U.el('button', { class: 'btn small', onclick: () => App.importProposed() }, 'Import recognised text…'),
        sourcesTable(p)),
      ME.RecogView ? fold('recog', 'Recognition and training', ...ME.RecogView.msFold(p)) : null,
      ME.Features.on('tagSummary') ? fold('tags', 'Tags and attributes', ME.TagSummary.panel(p, () => App.flush(), App.goPlace)) : null,
      fold('file', 'Project file and backups',
        storageNote,
        U.el('p', { class: 'help' }, 'Everything is saved automatically in this browser. Keep a backup file as well (Ctrl+S, or Export › Backup file), especially before clearing browser data or moving to another computer.'),
        U.el('div', { class: 'btn-row' },
          U.el('button', { class: 'btn small', onclick: () => App.saveToFile() }, 'Save backup file'),
          U.el('button', { class: 'btn small ghost', onclick: () => App.showBackups() }, 'Restore an automatic backup…'))),
    ].filter(Boolean));
  }

  /* ---------- text proposed by a program ---------- */

  App.acceptProposed = function (all) {
    const p = App.project, e = entry(), H = ME.HTR;
    App.flush();
    const pend = H.pendingOn(p, e.label);
    if (!pend.length) { U.toast('No proposed lines on this folio side'); return; }
    if (all) {
      const untrusted = [...new Set(pend.map((x) => x.src))].map((id) => H.source(p, id)).filter((s) => !H.trusted(s));
      if (untrusted.length) { U.toast('Lines from ' + H.describe(untrusted[0]) + ' are accepted one at a time until it passes the memorisation test (Manuscript tab)', 'warn', 7000); return; }
      for (const x of pend) { H.accept(p, e.label, x.box, x.i); const el = Editor.lineEl(x.box, x.i); if (el) { el.classList.remove('proposed'); el.title = ''; } }
      H.doubt(p, e.label);
      U.toast('Accepted ' + pend.length + ' line(s) on this side');
    } else {
      const cur = Editor.current;
      if (!cur || !pend.some((x) => x.box === cur.box && x.i === cur.i)) { U.toast('Put the cursor in a proposed line first'); return; }
      H.accept(p, e.label, cur.box, cur.i);
      const el = Editor.lineEl(cur.box, cur.i);
      if (el) { el.classList.remove('proposed'); el.title = ''; }
      H.doubt(p, e.label);
      U.toast('Accepted' + (pend.length > 1 ? '; ' + (pend.length - 1) + ' proposed line(s) left on this side' : ''));
    }
    App.changed();
    App.refreshSidebar();
  };

  function proposedPanel() {
    const p = App.project, H = ME.HTR;
    if (!H) return;
    const pend = H.pendingOn(p, entry().label);
    if (!pend.length) return;
    const srcs = [...new Set(pend.map((x) => x.src))].map((id) => H.source(p, id)).filter(Boolean);
    $('tab-folio').prepend(U.el('div', { class: 'proposed-panel' },
      U.el('strong', null, pend.length + ' proposed line(s) on this side'), ' from ' + srcs.map(H.describe).join('; ') + '. Read and correct each, then accept it with ' + Commands.keyLabel('Y') + '.',
      U.el('div', { class: 'btn-row' }, U.el('button', { class: 'btn small', disabled: !srcs.every(H.trusted), title: srcs.every(H.trusted) ? 'Accept every proposed line on this side as read' : 'AI output is accepted a line at a time until it passes the memorisation test (Manuscript tab)', onclick: () => App.acceptProposed(true) }, 'Accept all on this side'))));
  }

  function sourcesTable(p) {
    const H = ME.HTR;
    if (!H || !(p.sources || []).length) return null;
    return U.el('table', { class: 'ed-table sources' }, U.el('thead', null, U.el('tr', null, ['Source', 'Lines', 'Accepted', 'Error rate', 'Memorisation', ''].map((h) => U.el('th', null, h)))),
      U.el('tbody', null, H.stats(p).map((r) => U.el('tr', null,
        U.el('td', null, H.describe(r.src), U.el('div', { class: 'help' }, H.KINDS[r.src.kind] || r.src.kind)),
        U.el('td', { class: 'num' }, String(r.proposed)), U.el('td', { class: 'num' }, String(r.accepted)),
        U.el('td', { class: 'num', title: 'Characters changed by you, out of those in the accepted lines' }, r.cer === null ? '—' : (100 * r.cer).toFixed(1) + '% of ' + r.chars),
        U.el('td', null, r.src.deviation ? U.el('span', { class: 'ed-tag ' + (r.src.deviation.pass ? '' : 'bad') }, r.src.deviation.pass ? 'passed' : 'failed') : r.src.kind === 'ai' ? U.el('span', { class: 'ed-tag warn' }, 'not tested') : '—'),
        U.el('td', null, ME.Features.on('memTest') || r.src.kind === 'ai' ? U.el('button', { class: 'btn small', onclick: () => App.testSource(r.src.id) }, 'Test…') : null)))));
  }

  App.importProposed = async function () {
    const p = App.project, H = ME.HTR;
    App.flush();
    const files = await new Promise((resolve) => { const inp = U.el('input', { type: 'file', multiple: true, accept: '.xml,.txt,application/xml,text/xml,text/plain' }); inp.addEventListener('change', () => resolve(Array.from(inp.files))); inp.click(); });
    if (!files.length) return;
    const pages = [];
    let meta = {}, format = '';
    for (const f of files) {
      try {
        const r = H.parse(f.name, await f.text());
        format = format && format !== r.format ? 'mixed' : r.format;
        if (!meta.software) meta = r.meta;
        for (const pg of r.pages) pages.push(Object.assign({ file: f.name }, pg));
      } catch (e) { U.toast('Could not read ' + f.name + ': ' + e.message, 'err', 6000); return; }
    }
    if (!pages.length) { U.toast('No lines of text found', 'warn'); return; }
    const labels = App.entries.map((x) => x.label);
    const start = App.idx;
    const pageSel = pages.map((pg, k) => U.el('select', { 'aria-label': 'Folio for page ' + (k + 1) }, U.el('option', { value: '' }, 'leave out'), labels.map((l, j) => U.el('option', { value: l, selected: j === start + k }, l))));
    const boxes = Model.LAYOUTS[Model.pageLayout(p, entry().label)].boxes;
    const nRegions = Math.max(...pages.map((pg) => pg.regions.length));
    const first = pages[0];
    const regionSel = Array.from({ length: nRegions }, (_, j) => U.el('select', { 'aria-label': 'Block for region ' + (j + 1) }, boxes.map((b) => U.el('option', { value: b, selected: b === 'main' }, Model.BOX_LABEL[b]))));
    const kind = U.el('select', { 'aria-label': 'What made it' }, Object.entries(H.KINDS).map(([k, t]) => U.el('option', { value: k, selected: k === (format === 'text' ? 'ai' : 'htr') }, t)));
    const txt = (v, ph, label) => U.el('input', { type: 'text', value: v || '', placeholder: ph || '', 'aria-label': label });
    const software = txt(meta.software, 'e.g. Transkribus, Kraken', 'Program'), model = txt('', 'e.g. a model name', 'Model'), version = txt(meta.version, '', 'Version'), date = txt((meta.date || new Date().toISOString()).slice(0, 10), 'YYYY-MM-DD', 'Date');
    const prompt = U.el('textarea', { rows: 3, placeholder: 'the prompt given to the AI, exactly; only its SHA-256 hash is kept', 'aria-label': 'Prompt' });
    const promptRow = U.el('label', { class: 'field' }, U.el('span', null, 'Prompt'), prompt);
    const showPrompt = () => { promptRow.hidden = kind.value !== 'ai'; };
    kind.addEventListener('change', showPrompt); showPrompt();
    const field = (label, el) => U.el('label', { class: 'field' }, U.el('span', null, label), el);
    const body = U.el('div', { class: 'xv' },
      U.el('p', { class: 'help' }, files.length + ' file(s), ' + (format === 'text' ? 'plain text' : format) + ', ' + pages.length + ' page(s), ' + pages.reduce((a, pg) => a + pg.regions.reduce((b, r) => b + r.lines.length, 0), 0) + ' line(s). Lines go only into empty lines; nothing you have typed is changed.'),
      U.el('h4', null, 'Which folio side each page is'),
      U.el('table', { class: 'ed-table' }, U.el('tbody', null, pages.map((pg, k) => U.el('tr', null, U.el('td', null, (pg.image || pg.file) + (pages.length > 1 ? ' · page ' + (k + 1) : '')), U.el('td', null, pageSel[k]))))),
      nRegions > 1 ? U.el('h4', null, 'Which block each region of text goes to') : null,
      nRegions > 1 ? U.el('table', { class: 'ed-table' }, U.el('tbody', null, regionSel.map((sel, j) => U.el('tr', null, U.el('td', null, 'Region ' + (j + 1) + (first.regions[j] && first.regions[j].type ? ' (' + first.regions[j].type + ')' : '') + (first.regions[j] && first.regions[j].lines[0] ? ': ' + first.regions[j].lines[0].text.slice(0, 40) + '…' : '')), U.el('td', null, sel))))) : null,
      U.el('h4', null, 'What made it'),
      U.el('div', { class: 'xv-grid' }, field('Kind', kind), field('Program', software), field('Model', model), field('Version', version), field('Date', date)),
      promptRow);
    const ok = await UI.modal({ title: 'Import recognised text', body, wide: true, buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Import as proposed', value: true, kind: 'primary' }] });
    if (!ok) return;
    let src;
    try {
      src = H.addSource(p, { kind: kind.value, software: software.value.trim(), model: model.value.trim(), version: version.value.trim(), date: date.value.trim(), promptHash: kind.value === 'ai' ? await H.hash(prompt.value) : null, format: format === 'text' ? 'plain text' : format, file: files.map((f) => f.name).join(', ') });
    } catch (e) { U.toast(e.message, 'warn', 6000); return; }
    await Store.backupNow(p);
    const res = H.place(p, { pages }, { labels: pageSel.map((s) => s.value), boxes: regionSel.length ? regionSel.map((s) => s.value) : ['main'], src: src.id });
    App.changed();
    rerender();
    U.toast(res.placed + ' line(s) proposed on ' + res.folios.length + ' folio side(s)' + (res.skipped ? '; ' + res.skipped + ' left out where you had typed already' : ''), 'ok', 6000);
    if ($('tab-ms') && !$('tab-ms').hidden) renderMsTab();
  };

  App.testSource = async function (srcId) {
    const p = App.project, H = ME.HTR;
    App.flush();
    const s = H.source(p, srcId);
    const ref = U.el('textarea', { rows: 6, placeholder: 'the same passage as a printed edition has it', 'aria-label': 'Printed text of the passage' });
    const out = U.el('div');
    const run = U.el('button', { class: 'btn small primary', onclick: () => {
      const r = H.deviationTest(p, srcId, ref.value);
      out.innerHTML = '';
      if (!r.tested) { out.append(U.el('p', { class: 'nv-warn' }, r.why)); return; }
      s.deviation = { date: new Date().toISOString().slice(0, 10), places: r.places.length, kept: r.kept, memorised: r.memorised, other: r.other, pass: r.pass };
      App.changed();
      out.append(U.el('p', { class: r.pass ? 'nv-ok' : 'nv-warn' }, r.places.length + ' place(s) where the manuscript differs from the printed text: the proposal kept the manuscript’s reading at ' + r.kept + ', wrote the printed one at ' + r.memorised + ', and something else at ' + r.other + '. ' + (r.pass ? 'Passed.' : r.why || 'Failed: it writes the text it knows too often to be accepted a folio at a time.')),
        U.el('table', { class: 'ed-table' }, U.el('thead', null, U.el('tr', null, ['Manuscript', 'Printed', 'Proposed', ''].map((h) => U.el('th', null, h)))),
          U.el('tbody', null, r.places.slice(0, 200).map((x) => U.el('tr', null, U.el('td', null, x.manuscript || '—'), U.el('td', null, x.printed || '—'), U.el('td', null, x.proposed || '—'), U.el('td', null, x.verdict === 'kept' ? '✓ kept' : x.verdict === 'memorised' ? 'printed text' : 'other'))))));
    } }, 'Test');
    await UI.modal({ title: 'Does it read, or remember?', wide: true, body: U.el('div', { class: 'xv' },
      U.el('p', { class: 'help' }, 'A model that has seen a famous text may write that text rather than what the manuscript has. This test uses the lines of ' + H.describe(s) + ' that you have corrected and accepted: give the same passage as printed, and wherever your manuscript differs from it, Manuscribe looks at what the source proposed. It passes if at least five such places are tested and at most one in ten shows the printed reading. AI output must pass before its lines can be accepted a folio side at a time.'),
      ref, U.el('div', { class: 'nv-head' }, run), out), buttons: [{ label: 'Close', value: null }] });
    renderMsTab();
  };

  App.showBackups = async function () {
    const list = await Store.listBackups(App.project.id);
    if (!list.length) { U.toast('No automatic backups yet (one is kept every 20 minutes while you work)'); return; }
    const box = U.el('div', { class: 'backup-list' });
    let pick = null;
    for (const b of list) {
      const d = JSON.parse(b.data);
      const n = Object.values(d.pages || {}).filter(Model.pageHasContent).length;
      box.appendChild(U.el('label', { class: 'backup-item' }, U.el('input', { type: 'radio', name: 'bk', onchange: () => { pick = b; } }), new Date(b.when).toLocaleString() + ' — ' + n + ' folio side(s) with text'));
    }
    const ok = await UI.modal({
      title: 'Automatic backups', body: U.el('div', null, U.el('p', { class: 'help' }, 'Restoring replaces the current state of the project (a backup of the current state is downloaded first).'), box),
      buttons: [{ label: 'Cancel', kind: 'ghost', value: null }, { label: 'Restore', kind: 'danger', value: true, validate: () => !!pick }],
    });
    if (!ok || !pick) return;
    U.download(baseName() + '-before-restore.manuscribe.json', projectJson(), 'application/json');
    const p = Model.upgrade(JSON.parse(pick.data));
    await Store.putProject(p);
    await App.open(p.id);
    U.toast('Backup restored', 'ok');
  };

  /* ---------- settings & help ---------- */

  /* Settings: how much is shown and the language features, for this browser; and, with a transcription open, its
     own settings. */
  App.showSettings = async function (tab) {
    const onProject = !!App.project && !document.body.classList.contains('no-project');
    const F = ME.Features;
    const tabs = U.el('div', { class: 'nv-head st-tabs' });
    const body = U.el('div', { class: 'st-body' });
    let form = null, kept = null;
    // the level changed in the Interface tab: the Transcription tab is built afresh, with what was typed in it kept
    const onFeatures = () => { if (form) kept = form.values(); form = null; };
    F.onChange(onFeatures);
    const sections = [['interface', 'Interface']].concat(onProject ? [['transcription', 'Transcription']] : [], ME.RecogView ? [['recognition', 'Recognition']] : []);
    const show = (k) => {
      for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.k === k));
      body.innerHTML = '';
      if (k === 'interface') body.append(F.panel(U));
      else if (k === 'recognition') body.append(ME.RecogView.settingsPanel());
      else {
        const s = App.project.settings;
        if (!form) {
          form = UI.form([
            { n: 'modifier', label: 'Shortcut key for tags', type: 'select', options: ['alt', 'ctrlalt'], labels: [U.isMac ? 'Option ⌥ + letter' : 'Alt + letter', U.isMac ? 'Control ⌃ + Option ⌥ + letter (keeps ⌥ free for typing diacritics)' : 'Ctrl + Alt + letter'] },
            ...(F.on('translit') ? [
              { n: 'translit', label: 'Typing', type: 'select', options: Object.keys(Translit.SCHEMES), labels: Object.values(Translit.SCHEMES).map((x) => x.label), help: 'If an input method such as Keyman misbehaves here, choose the matching built-in scheme and switch the input method off.' },
              { n: 'geminate', label: 'Gemination: double the consonant after r while typing (dharmma, sarvva)', type: 'checkbox' },
            ] : []),
            { n: 'paper', label: 'Paper colour of the typing area', type: 'select', options: ['auto', 'cream', 'white'], labels: ['Taken from the PDF', 'Cream', 'White'] },
            { n: 'guide', label: 'Line guide on the PDF', type: 'select', options: ['band', 'dim', 'off'], labels: ['Highlight the current line', 'Dim everything except the current line', 'Off'] },
            { n: 'showMarkers', label: 'Show paragraph / verse / quotation markers', type: 'checkbox' },
            { n: 'proofLevels', label: 'Proofreading levels, one per line', type: 'textarea', rows: 4, help: 'From the first to the last: what is checked at each level. A folio side is given its level in the status bar, at the foot of the typing area (or marked as text from OCR, not yet read), and every export says it: the TEI (<pb level="#proof2"/>, the levels in the header), the HTML page, the Markdown, the conspectus of an edition.' },
            { n: 'noAnchorIds', label: 'Notes without a placeholder in the text (types, separated by commas)', type: 'text', help: 'Notes with one of these types (e.g. the name of the work, the folio number, the author) are shown only in the margin, with no mark in the line.' },
          ], Object.assign({}, s, { proofLevels: Model.proofLevels(App.project).join('\n') }, kept));
        }
        body.append(form.el);
      }
    };
    for (const [k, label] of sections) tabs.append(U.el('button', { class: 'btn small', dataset: { k }, onclick: () => show(k) }, label));
    show(tab && sections.some(([k]) => k === tab) ? tab : onProject ? 'transcription' : 'interface');
    const ok = await UI.modal({ title: 'Settings', body: U.el('div', null, sections.length > 1 ? tabs : null, body), buttons: [{ label: 'Close', kind: 'ghost', value: null }].concat(onProject ? [{ label: 'Apply', kind: 'primary', value: true }] : []) });
    F.offChange(onFeatures);
    if (onProject && ok && (form || kept)) {
      const v = form ? form.values() : kept;
      const s = App.project.settings;
      if (v.translit && v.translit !== 'off') v.translitLast = v.translit;
      if (typeof v.proofLevels === 'string') v.proofLevels = v.proofLevels.split('\n').map((x) => x.trim()).filter(Boolean);
      Object.assign(s, v);
      TEI.setUnanchored(s.noAnchorIds);
      App.changed(true);
      Commands.buildToolbar($('toolbar'));
    }
    // what is shown may have changed
    if (onProject) { rerender(); App.refreshSidebar(); fillProofSelect(); } else if (ME.Edition.current && !$('edition-view').hidden) ME.Edition.draw();
  };

  App.showHelp = function () {
    const k = Commands.keyLabel;
    const rows = (items) => U.el('table', { class: 'keys' }, items.map(([a, b]) => U.el('tr', null, U.el('td', null, U.el('kbd', null, a)), U.el('td', null, b))));
    const tagRows = Commands.REG.filter((c) => c.tag).map((c) => [k(c.key), c.label + ' <' + c.tag + '>' + (c.shiftRun ? (c.group === 'structure' ? ' — with Shift: end it' : ' — with Shift: choose attributes first') : '')]);
    const body = U.el('div', { class: 'help-body' },
      U.el('div', { class: 'help-cols' },
        U.el('div', null,
          U.el('h3', null, 'Typing'),
          rows([
            ['Enter', 'Go to the next line; on the last line of a block, a new line is added. The line being typed stays in the middle of the pane, and so does its line on the PDF'],
            ['Backspace', 'In an empty line that was added: remove it again'],
            ['↑ ↓', 'Line above / below — also across blocks'],
            [U.isMac ? '⌥ ↑ ↓ ← →' : 'Alt + arrows', 'Go to the block above / below / left / right (e.g. the top commentary)'],
            ['Tab / Shift+Tab', 'Next / previous block'],
            ['Shift+arrows, drag, Shift+click', 'Select over several lines, then press a tag shortcut'],
            ['Backspace / Delete', 'On a selection over several lines: delete its text (asks you to confirm twice)'],
            ...(ME.Features.pack('south-asian').active ? [['→ · ← · Shift+← →', '→ jumps a whole akṣara (conjuncts too); ← and Backspace go one sign at a time, e.g. between क and ि of कि; Shift+← → select sign by sign, and go on to the next line at the end of a line']] : []),
            ['In a marginal note', 'Click its text and type or tag as in a line. Enter or Esc goes back to the line; its number opens the place, language and hand'],
            [k('Period'), 'Mark where a tag starts; then press the tag shortcut where it ends (any line or folio)'],
            ['← at start · → at end', 'Previous / next line'],
            ['→ at the end of a tag', 'Leave the tag and continue typing outside it'],
            [U.isMac ? '⌘Z  ⌘⇧Z' : 'Ctrl+Z  Ctrl+Y', 'Undo / redo (per folio side)'],
            [k('K'), 'Transliteration input on/off (set the scheme in Settings)'],
            [k('PageDown') + ' / ' + k('BracketRight'), 'Next folio side'],
            [k('PageUp') + ' / ' + k('BracketLeft'), 'Previous folio side'],
            [U.isMac ? '⌘S' : 'Ctrl+S', 'Save a backup file of the project'],
          ]),
          U.el('h3', null, 'Working with tags'),
          rows([
            [k('Enter'), 'Edit the tag at the cursor (or double-click it)'],
            [k('Backspace'), 'Remove the tag at the cursor (keeps the text)'],
            [k('T'), 'Find any tag or command by name'],
            [k('Slash') + ' or F1', 'This help'],
          ]),
          U.el('p', { class: 'help' }, 'Select text and press a shortcut to tag it. With nothing selected, wrapping tags (deletion, unclear…) start empty: type the text, then press the shortcut again or → to leave. Paragraph, verse and quotation markers may run across lines and folios; they become nested <p>, <lg>/<l> and <quote> on export.'),
          U.el('h3', null, 'Recognition and the scan'),
          rows([
            ...(Commands.REG.some((c) => c.id === 'recognise') ? [[k('J'), 'Recognise folio sides: the lines read are proposed in the empty lines of the blocks (Settings › Recognition installs the models)']] : []),
            [k('Y'), 'Accept the line proposed, once corrected'],
            [k('Y', true), 'Accept every line proposed on this folio side'],
            ['Click on the scan', 'Go to the line clicked, the cursor at the letter under the pointer'],
            ['Drag the scan', 'Move it by hand; ↩ Follow makes it follow the line being typed again'],
            [(U.isMac ? '⌘' : 'Ctrl') + ' + wheel', 'Zoom the scan in or out'],
          ])),
        U.el('div', null, U.el('h3', null, 'Tags (Saktumiva TEI)'), rows(tagRows))),
      // the keys of an edition's Collate step, which take no modifier: they act only where the text or the table has the focus
      U.el('h3', null, 'In an edition'),
      U.el('div', { class: 'help-cols' },
        U.el('div', null,
          U.el('p', { class: 'help' }, 'Collate › Text, word by word: click the text first.'),
          rows([
            ['N / P  (↓ ↑)', 'Next / previous place where the witnesses differ'],
            ['1 – 9', 'Choose that reading'],
            ['A', 'Make the proposed reading your decision'],
            ['E', 'Emend the place'],
            ['Delete', 'Withdraw the decision'],
            ['] / [', 'Next / previous block'],
            ['Shift+click', 'Choose a range of words; Esc leaves it'],
            [U.isMac ? '⌘Z  ⌘⇧Z' : 'Ctrl+Z  Ctrl+Shift+Z', 'Undo / redo'],
          ])),
        U.el('div', null,
          U.el('p', { class: 'help' }, 'Collate › the letter table: click a cell first.'),
          rows([
            ['Arrows', 'Select a cell; Shift+← → widens the selection'],
            [U.isMac ? '⌥ ← →' : 'Alt + ← →', 'Move the selected reading one column'],
            ['N / P', 'Next / previous column where the witnesses differ'],
            ['M · S · W', 'Merge with the next column · split this reading off · swap with the next column'],
            ['B · L · T', 'Word boundary before the column · lock the columns · mark a transposition'],
            [U.isMac ? '⌘Z  ⌘⇧Z' : 'Ctrl+Z  Ctrl+Shift+Z', 'Undo / redo'],
          ]))),
      U.el('h3', null, 'Calibration'),
      U.el('p', null, 'Folio tab → Calibrate: draw the leaf and each block on the PDF. The typing area then has exactly the proportions of the manuscript and a band on the PDF follows the line you are typing.'));
    UI.modal({ title: 'Shortcuts & tag guide', body, wide: true, buttons: [{ label: 'The guide', value: 'guide', kind: 'ghost', left: true }, { label: 'Close', kind: 'primary', value: null }] })
      .then((v) => { if (v === 'guide') App.showGuide(); });
  };

  /* The guide: the way from a PDF to an edition, in seven steps, each with an example, and from the first to the sixth
     a picture of the step as it was done on one manuscript (tests/guide-shots.js takes them: LDII 82320, folio 1r, its
     Viviktanāmasaṃgraha). Short on purpose: the README is the manual, and the help (F1) lists the keys. The keys are
     shown with the modifier this project uses. A picture is shown at the step's width; a click shows it at its own size. */
  App.showGuide = function () {
    const k = Commands.keyLabel;
    const shot = (file, alt) => U.el('img', { class: 'guide-shot', src: 'img/guide/' + file + '.webp', alt, title: alt + ' (click: at its own size)', loading: 'lazy', decoding: 'async',
      onclick: (e) => e.currentTarget.classList.toggle('full') });
    const step = (n, title, text, example, ...shots) => U.el('section', { class: 'guide-step' },
      U.el('h3', null, U.el('span', { class: 'guide-n' }, String(n)), title),
      U.el('p', null, text),
      example ? U.el('p', { class: 'guide-ex' }, example) : null,
      shots.length ? U.el('div', { class: 'guide-shots' }, shots) : null);
    const body = U.el('div', { class: 'help-body guide' },
      U.el('p', { class: 'help' }, 'From the scans of a manuscript to a transcription, and from several transcriptions to an edition. Everything stays in this browser.'),
      step(1, 'Bring in the manuscript',
        'On the start screen, click ＋ New transcription and choose the PDF of the manuscript. Give the title of the text, the siglum of this manuscript, its language and script, its layout, and the folio the first page of the PDF shows.',
        'Example: the Viviktanāmasaṃgraha, siglum A, Sanskrit in Devanagari, linear, 13 lines of about 100 akṣaras; the PDF\u2019s first page is the library\u2019s cover, so its second page shows folio 1r, one folio side to a page.',
        shot('1-new', 'The New transcription dialog filled in for a manuscript of the Viviktanāmasaṃgraha')),
      step(2, 'Let recognition read it (OCR)',
        'Once only: ⚙ Settings › Recognition fetches the recognition pack, which then works without the internet. Above the scan, ⚡ Recognise (' + k('J') + ') reads the folio side: its blocks are found, and its lines proposed. The letters it was unsure of are marked. If a block is found wrongly, ⌖ Calibrate lets you draw it.',
        'Example: ⚡ Recognise above folio 1r: its 13 lines are proposed in a few seconds, the letters recognition was unsure of shaded, and the side marked “OCR: recognised, not yet read” in the status bar.',
        shot('2-read', 'Folio 1r and the 13 lines recognition proposed for it')),
      step(3, 'Correct the lines',
        'Click a line, or click it on the scan, and correct it against the scan beside it. A line still as recognition proposed it is marked as proposed; ' + k('Y') + ' accepts it once it is right, and ' + k('Y', true) + ' accepts every line of the side. ' + k('PageDown') + ' goes to the next folio side. Without recognition, simply type: Enter at the end of each line of the manuscript.',
        'Example: recognition proposed श्रीहेमवंद्राचार्यः; the scan reads श्रीहेमचंद्राचार्यः: correct it, then ' + k('Y') + '. Above, the first seven lines are corrected and accepted; those below are still as proposed. Once the side is read, mark it so in the status bar (Level 1: First reading).',
        shot('3-correct', 'The first seven lines corrected and accepted, the rest still as recognition proposed them')),
      step(4, 'Tag what the scribe did, and the text\u2019s structure',
        'Select the text and press its key, or click its button in the bar of tags: ' + k('D') + ' a deletion, ' + k('A') + ' an addition, ' + k('U') + ' an unclear reading, ' + k('N') + ' a note. ' + k('V') + ' begins a verse and asks for its ID, ' + k('L') + ' begins its next line, ' + k('V', true) + ' ends it; ' + k('P') + ' does the same for a paragraph. Give the IDs yourself: an edition compares its manuscripts by them.',
        'Example: a word the scribe struck out: select it, ' + k('D') + '; one added above the line: ' + k('A') + '; a reading not certain: ' + k('U') + '; a note of your own: ' + k('N') + ', in English, responsibility editorial. The opening verses of the commentary: ' + k('V') + ', IDs c0-1 and c0-2; its comment on verse 1.1: ' + k('P') + ', ID c1.1-1.',
        shot('4-tags', 'A deletion, an addition above the line, an unclear reading and a note in the lines, and the note in the Tag panel')),
      step(5, 'Export the transcription',
        'Export… in the top bar: TEI XML for Saktumiva and other programs, or an HTML page to read and print (Print › Save as PDF). The dialog lists any problems first.',
        'Example: Export… › TEI XML, or an HTML page › Download .xml. The text outside any paragraph or verse (the invocation, the comment that runs on to folio 1v) is listed first: it is wrapped in paragraphs of its own.',
        shot('5-xml', 'The TEI XML of the transcription, ready to download')),
      step(6, 'Make an edition from several transcriptions',
        'On the start screen, ＋ New edition. It goes in three steps. 1 Witnesses: Add witnesses… adds the transcriptions, each with its own siglum; their IDs are checked. 2 Collate: the witnesses are compared block by block; in Text, word by word, the places where they differ are coloured: choose a reading (1–9), or emend. 3 Publish: the editor, the version and the licence; Export… then writes the edited text with its apparatus as PDF, HTML, LaTeX, Markdown or TEI.',
        'Example: a second transcription of the same side, B, with a few readings of its own, brought in from its XML; the two collated, A trusted first: 10 places where they differ. In block c1.1-1, B omits च नाम्नी: A\u2019s reading is chosen (1). Export… › PDF gives the edited text with its apparatus at the foot of the page, the editor\u2019s note among it.',
        shot('6-collate', 'The collation of block c1.1-1: the places where the witnesses differ, coloured, and a reading chosen'),
        shot('6-pdf', 'A page of the edition as exported to PDF: the text and its apparatus')),
      step(7, 'Keep it safe',
        'The work is saved in this browser as you go, but clearing the browser\u2019s data deletes it. ' + (U.isMac ? '⌘S' : 'Ctrl+S') + ' saves a backup file of a transcription; Back up everything on the start screen saves all of it. Open a backup or file… reads one back, here or on another computer.',
        null),
      U.el('p', { class: 'help' }, 'Every key: ? (F1). Every detail: the manual, ', U.el('a', { href: 'https://github.com/drdhaval2785/manuscribe#readme', target: '_blank', rel: 'noopener' }, 'README'), ' (online).'));
    UI.modal({ title: 'A short guide', body, wide: true, buttons: [{ label: 'Close', kind: 'primary', value: null }] });
  };

  /* ---------- chrome ---------- */

  /* The side panel: shown or hidden. On a computer the choice is the project's; on a phone or a tablet held upright
     the panel is a sheet over the text for this visit only, and the computer's setting is left as it is. */
  App.toggleSidebar = function (open) {
    const on = open === undefined ? !document.body.classList.contains('sidebar-open') : !!open;
    document.body.classList.toggle('sidebar-open', on);
    if (!App.project || (ME.Device && ME.Device.sheets())) return;
    App.project.ui.sidebar = on;
    App.changed(true);
  };

  // View › Segmenter's lines, ticked or not
  function segmentsButton() {
    const b = $('btn-segments');
    b.setAttribute('aria-pressed', String(!!PdfView.showSegments));
    b.textContent = (PdfView.showSegments ? '✓ ' : '') + 'Segmenter’s lines';
  }

  function applyUiState() {
    const p = App.project;
    const ui = p.ui;
    $('pdf-pane').style.height = Math.round(U.clamp(ui.split || 0.46, 0.12, 0.85) * 100) + '%';
    // on a phone or a tablet held upright the panel is a sheet, opened by hand: the computer's setting is not applied
    document.body.classList.toggle('sidebar-open', !!ui.sidebar && !(ME.Device && ME.Device.sheets()));
    $('sel-layout').value = p.layout.type;
    PdfView.mode = ui.pdfMode || 'leaf';
    PdfView.zoom = ui.pdfZoom || 1;
    PdfView.rotation = ui.rotation || 0;
    $('pdf-zoom').textContent = Math.round(PdfView.zoom * 100) + '%';
    $('btn-pdf-mode').textContent = PdfView.mode === 'leaf' ? 'Leaf' : 'Page';
    PdfView.showSegments = !!ui.segments;
    segmentsButton();
    PdfView.setFilters(ui.filters || {});
    Editor.zoom = ui.editorZoom || 1;
    // a phone: the device's own sizes (narrow.js), not the project's
    const N = ME.Narrow;
    if (N && N.on()) {
      $('pdf-pane').style.height = Math.round(N.split() * 100) + '%';
      const st = N.state();
      if (st.pdf) PdfView.zoom = st.pdf;
      if (N.view() === 'lines') Editor.zoom = st.lv || 1; else if (st.ed) Editor.zoom = st.ed;
      $('pdf-zoom').textContent = Math.round(PdfView.zoom * 100) + '%';
    }
    $('ed-zoom').textContent = Math.round(Editor.zoom * 100) + '%';
    $('font-size').textContent = Math.round((p.settings.textScale || 1) * 100) + '%';
  }
  App.applyUi = () => { if (App.project) applyUiState(); };

  function wireChrome() {
    $('btn-new').onclick = () => App.newProject();

    $('btn-projects').onclick = () => App.showStart();
    $('btn-export').onclick = () => { App.flush(); ME.ExportView.open({ kind: 'project', project: App.project, entry: entry() }); };
    $('btn-settings').onclick = () => App.showSettings();
    $('btn-help').onclick = () => App.showHelp();
    $('btn-guide').onclick = () => App.showGuide();
    $('btn-start-guide').onclick = () => App.showGuide();
    $('btn-sidebar').onclick = () => App.toggleSidebar();
    $('side-backdrop').onclick = () => App.toggleSidebar(false);
    $('side-close').onclick = () => App.toggleSidebar(false);
    $('sel-layout').innerHTML = '';
    for (const [k, L] of Object.entries(Model.LAYOUTS)) $('sel-layout').appendChild(U.el('option', { value: k }, L.label));
    $('sel-layout').onchange = (e) => App.setLayout(e.target.value, 'default');
    $('sel-folio').onchange = (e) => App.go(+e.target.value);
    $('btn-prev').onclick = () => App.step(-1);
    $('btn-next').onclick = () => App.step(1);
    $('btn-copy-folio').addEventListener('mousedown', (e) => e.preventDefault());
    $('btn-copy-folio').onclick = async () => {
      App.flush();
      const r = Export.folioXml(App.project, entry());
      if (!r.xml) { U.toast('Folio ' + entry().label + ' has no text yet', 'warn'); return; }
      if (await U.copyText(r.xml)) U.toast('Copied the XML of folio ' + entry().label + ' (' + r.lines + ' lines)', 'ok');
      else U.toast('Could not copy to the clipboard', 'warn');
    };
    $('translit-badge').onclick = () => App.toggleTranslit();
    $('sel-proof').onchange = () => { const e = entry(); if (!App.project || !e) return; Model.setLevel(App.project, e.label, $('sel-proof').value); App.changed(); fillFolioSelect(); if (App.project.ui.sidebarTab === 'folio') App.refreshSidebar(); };
    // the recogniser's confidence in the akṣara under the mouse (showOcrConf), looked up once a frame
    let hoverAt = null;
    $('editor-pane').addEventListener('mousemove', (ev) => {
      if (!hoverAt) requestAnimationFrame(() => {
        const at = hoverAt; hoverAt = null;
        if (!at) return;
        const e = entry();
        const c = App.project && e && ME.HTR && ME.HTR.confAtPoint ? ME.HTR.confAtPoint(App.project, e.label, at.x, at.y) : null;
        hoverConf = c ? Object.assign(c, { label: e.label }) : null;
        showOcrConf();
      });
      hoverAt = { x: ev.clientX, y: ev.clientY };
    });
    $('editor-pane').addEventListener('mouseleave', () => { hoverAt = null; hoverConf = null; showOcrConf(); });
    // the line above or below, for a phone's keyboard, which has no arrows; the caret stays in the typing area
    for (const [id, dir] of [['btn-line-up', -1], ['btn-line-down', 1]]) {
      $(id).onpointerdown = (e) => e.preventDefault();
      $(id).onclick = () => { const line = Editor.activeLine(); if (line) Editor.verticalMove(line, dir); else U.toast('Tap a line first'); };
    }
    for (const t of U.$$('.side-tab')) t.onclick = () => { App.project.ui.sidebarTab = t.dataset.tab; App.changed(true); App.refreshSidebar(); };

    // PDF controls
    $('btn-zoom-in').onclick = () => PdfView.setZoom(PdfView.zoom * 1.2);
    $('btn-zoom-out').onclick = () => PdfView.setZoom(PdfView.zoom / 1.2);
    $('pdf-zoom').onclick = () => PdfView.setZoom(1);
    $('btn-pdf-mode').onclick = () => {
      const m = PdfView.mode === 'leaf' ? 'page' : 'leaf';
      App.project.ui.pdfMode = m;
      $('btn-pdf-mode').textContent = m === 'leaf' ? 'Leaf' : 'Page';
      PdfView.setMode(m);
      App.changed(true);
    };
    $('btn-rotate').onclick = () => { App.project.ui.rotation = ((App.project.ui.rotation || 0) + 90) % 360; PdfView.setRotation(App.project.ui.rotation); App.changed(true); };
    // the lines recognition's segmenter found, over the scan, or not; kept with the project, as Leaf or Page is
    $('btn-segments').onclick = () => {
      const on = !PdfView.showSegments;
      App.project.ui.segments = on;
      const n = PdfView.setSegments(on);
      segmentsButton();
      App.changed(true);
      if (on && !n) U.toast(Model.foundLines(App.project, entry()).lines.length ? 'This side was read with the page turned otherwise: turn it back (View › Rotate) to see its lines' : 'Recognition has not read this side: there are no lines of the segmenter’s to show', 'info', 5000);
    };
    $('btn-follow').onclick = () => PdfView.resumeFollow();
    $('btn-follow').onpointerdown = (e) => e.preventDefault(); // the caret stays in its line
    $('btn-calibrate').onclick = () => App.calibrate();
    $('btn-recognise').onclick = () => ME.RecogView && ME.RecogView.recognise();
    $('btn-filters').onclick = () => {
      const pop = $('filters-pop');
      pop.hidden = !pop.hidden;
      if (!pop.hidden) {
        const f = App.project.ui.filters;
        $('f-b').value = f.b; $('f-c').value = f.c; $('f-inv').checked = !!f.inv; $('f-gray').checked = !!f.gray;
      }
    };
    const onFilter = () => {
      const f = { b: +$('f-b').value, c: +$('f-c').value, inv: $('f-inv').checked, gray: $('f-gray').checked };
      App.project.ui.filters = f;
      PdfView.setFilters(f);
      App.changed(true);
    };
    ['f-b', 'f-c', 'f-inv', 'f-gray'].forEach((id) => $(id).addEventListener('input', onFilter));
    $('f-reset').onclick = () => { $('f-b').value = 100; $('f-c').value = 100; $('f-inv').checked = false; $('f-gray').checked = false; onFilter(); };
    // the values apply as the sliders move; Apply keeps them and puts the box away, as Esc does
    $('f-done').onclick = () => { $('filters-pop').hidden = true; };
    $('filters-pop').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); $('filters-pop').hidden = true; } });

    // editor zoom
    const setEd = (z) => {
      Editor.setZoom(z);
      $('ed-zoom').textContent = Math.round(Editor.zoom * 100) + '%';
      // a phone keeps its own sizes, the line view's apart from the folio's
      if (ME.Narrow && ME.Narrow.on()) { ME.Narrow.save({ [Editor.view === 'lines' ? 'lv' : 'ed']: Editor.zoom }); return; }
      App.project.ui.editorZoom = Editor.zoom; App.changed(true);
    };
    $('btn-ed-in').onclick = () => setEd(Editor.zoom * 1.15);
    $('btn-ed-out').onclick = () => setEd(Editor.zoom / 1.15);
    // back to 100%; on a phone, back to letters that can be read
    $('ed-zoom').onclick = () => { if (ME.Narrow && ME.Narrow.on()) { ME.Narrow.save({ [Editor.view === 'lines' ? 'lv' : 'ed']: null }); Editor.setZoom(1); ME.Narrow.fit(); } else setEd(1); };

    // size of the letters in the typing area (the lines and blocks keep their places)
    const setFont = (f) => {
      const s = App.project.settings;
      s.textScale = Math.round(U.clamp(f, 0.5, 2) * 20) / 20;
      $('font-size').textContent = Math.round(s.textScale * 100) + '%';
      Editor.relayout();
      App.changed(true);
    };
    $('btn-font-up').onclick = () => setFont((App.project.settings.textScale || 1) + 0.05);
    $('btn-font-down').onclick = () => setFont((App.project.settings.textScale || 1) - 0.05);
    $('font-size').onclick = () => setFont(1);
    for (const id of ['btn-font-up', 'btn-font-down', 'font-size']) $(id).addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the line

    // splitter between the PDF and the typing area
    const grip = $('midbar-grip');
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const ws = $('workspace').getBoundingClientRect();
      const move = (ev) => {
        const frac = U.clamp((ev.clientY - ws.top) / ws.height, 0.1, 0.85);
        $('pdf-pane').style.height = frac * 100 + '%';
        if (ME.Narrow && ME.Narrow.on()) ME.Narrow.save({ split: frac }); else App.project.ui.split = frac;
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); App.changed(true); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    App.boot().catch((e) => { console.error(e); U.toast('Startup failed: ' + e.message, 'err', 10000); });
  });
})(window.ME);
