'use strict';
/* Project data model: layouts, folio <-> PDF page mapping, block geometry, stream order. */
(function (ME) {
  const { U } = ME;

  const LAYOUTS = {
    linear: {
      label: 'Linear', desc: 'Text written line after line across the folio.',
      boxes: ['main'], streams: [{ key: 'main', boxes: ['main'] }],
    },
    tripatha: {
      label: 'Commentary above and below (tripāṭha)', desc: 'Main text in the centre; commentary continues from the top block to the bottom block.',
      boxes: ['top', 'main', 'bottom'], streams: [{ key: 'main', boxes: ['main'] }, { key: 'commentary', boxes: ['top', 'bottom'] }],
    },
    pancapatha: {
      label: 'Commentary on four sides (pañcapāṭha)', desc: 'Main text in the centre; commentary runs top → right → left → bottom.',
      boxes: ['top', 'left', 'main', 'right', 'bottom'], streams: [{ key: 'main', boxes: ['main'] }, { key: 'commentary', boxes: ['top', 'right', 'left', 'bottom'] }],
      tabOrder: ['main', 'top', 'right', 'left', 'bottom'], sides: true,
    },
    interlinear: {
      label: 'Commentary between the lines (interlinear)', desc: 'Main text in lines; the commentary is written above each line.',
      boxes: ['main', 'gloss'], streams: [{ key: 'main', boxes: ['main'] }, { key: 'gloss', boxes: ['gloss'] }], gloss: true,
    },
    /* Layouts of the codex (30 November 2026, from the Latin pages of HTR-United: a third in two columns, a sixth with a
       gloss between the lines and in the margins). The first column is the main block, so that whatever goes by the
       main block (recognition's rows, the phone's scan, a new line) goes by the first column; cb names the column
       breaks of the TEI as a folio's columns are cited (12ra, 12rb). */
    columns: {
      label: 'Two columns', desc: 'Text written in two columns on the page: the left one, then the right.',
      boxes: ['main', 'col2'], streams: [{ key: 'main', boxes: ['main', 'col2'] }],
      labels: { main: 'First column', col2: 'Second column' }, cb: { main: 'a', col2: 'b' },
    },
    glossed: {
      label: 'Glossed (between the lines and in the margins)', desc: 'Main text in the centre, glossed above its lines; a gloss in the margins runs top → left → right → bottom.',
      boxes: ['top', 'left', 'main', 'gloss', 'right', 'bottom'],
      streams: [{ key: 'main', boxes: ['main'] }, { key: 'gloss', boxes: ['gloss'] }, { key: 'commentary', boxes: ['top', 'left', 'right', 'bottom'] }],
      tabOrder: ['main', 'top', 'left', 'right', 'bottom'], gloss: true, sides: true,
      labels: { top: 'Top gloss', left: 'Left gloss', right: 'Right gloss', bottom: 'Bottom gloss' },
    },
  };

  const BOX_LABEL = { main: 'Main text', top: 'Top', bottom: 'Bottom', left: 'Left', right: 'Right', gloss: 'Interlinear', col2: 'Second column' };
  const BOX_COLOR = { leaf: '#e7b416', main: '#d9480f', top: '#2b8a3e', bottom: '#1971c2', left: '#9c36b5', right: '#0c8599', gloss: '#c2255c', col2: '#5f3dc4' };
  const STREAMS = {
    main: { label: 'Main text (mūla)', divType: 'base-text' },
    commentary: { label: 'Commentary', divType: 'commentary' },
    gloss: { label: 'Interlinear commentary', divType: 'interlinear-commentary' },
  };
  const DEFAULT_LINES = { main: 8, top: 5, bottom: 5, left: 20, right: 20, col2: 8 };

  const Model = { LAYOUTS, BOX_LABEL, BOX_COLOR, STREAMS, DEFAULT_LINES };
  // a block's name in a layout: its own (the first column of two), else the block's
  Model.boxLabel = (type, box) => ((LAYOUTS[type] && LAYOUTS[type].labels) || {})[box] || BOX_LABEL[box] || box;
  // the column break's n of a block (a and b for a codex's columns), and the block of an n read back
  Model.cbOf = (type, box) => ((LAYOUTS[type] && LAYOUTS[type].cb) || {})[box] || box;
  Model.boxOfCb = (n) => ({ a: 'main', b: 'col2' }[n] || n);

  Model.newProject = function (opts) {
    const now = Date.now();
    return {
      id: U.uid('ms'),
      version: 1,
      created: now,
      modified: now,
      meta: Object.assign({
        title: '', author: '', siglum: '', language: 'Sanskrit', shelfmark: '', repository: '', settlement: '', country: '',
        scribe: '', date: '', transcriber: '', script: 'sa-Deva', textLang: 'sa-Latn', form: 'pothi', material: '', notes: '',
      }, opts.meta || {}),
      // lettersPerLine: the usual number of akṣaras in a line, for the scan to follow the letter being typed (Follow)
      layout: { type: opts.layoutType || 'linear', lines: Object.assign({}, DEFAULT_LINES, opts.lines || {}), regions: {}, lettersPerLine: Math.max(5, +opts.lettersPerLine || 65) },
      folios: Object.assign({ firstPage: 1, startNo: 1, startSide: 'r', sidesPerPage: 1, overrides: {}, missing: '', pbWidth: null }, opts.folios || {}),
      pdf: opts.pdf || null,
      works: [],
      pages: {},
      settings: {
        modifier: U.isMac ? 'ctrlalt' : 'alt', translit: 'off', translitLast: 'itrans-deva', geminate: false, paper: 'auto',
        showMarkers: true, textScale: 1, guide: 'band', lastAttrs: {}, noAnchorIds: 'FR, HND, CSP',
        proofLevels: Model.DEFAULT_PROOF.slice(),
      },
      ui: { current: null, split: 0.46, sidebar: window.innerWidth > 1180, sidebarTab: 'tag', pdfMode: 'leaf', pdfZoom: 1, filters: { b: 100, c: 100, inv: false, gray: false } },
    };
  };

  // Fill in fields added in later versions so old saves keep working.
  Model.upgrade = function (p) {
    const fresh = Model.newProject({});
    for (const k of ['meta', 'settings', 'ui']) p[k] = Object.assign({}, fresh[k], p[k] || {});
    p.layout = Object.assign({}, fresh.layout, p.layout || {});
    p.layout.lines = Object.assign({}, DEFAULT_LINES, p.layout.lines || {});
    p.layout.regions = p.layout.regions || {};
    p.folios = Object.assign({}, fresh.folios, p.folios || {});
    p.folios.overrides = p.folios.overrides || {};
    p.works = p.works || [];
    p.pages = p.pages || {};
    for (const pg of Object.values(p.pages)) {
      Model.absorbLb(pg);
      for (const lines of Object.values(pg.boxes || {})) lines.forEach((l, i) => { if (l) lines[i] = ME.TEI.normalizeTags(l); });
    }
    for (const la of Object.values(p.settings.lastAttrs || {})) if (la && la.place) la.place = ME.TEI.plainPlace(la.place);
    return p;
  };

  /* ---------- explicit line breaks ----------
     pg.lb[box][i] = {n, brk}: the number given to line i in imported or pasted XML, and whether
     its <lb> explicitly had break="no". Whether a word runs over a line break otherwise follows
     from the text: a line that does not end in a space continues on the next one. */

  Model.setLb = function (pg, box, i, lb) {
    if (!lb) return;
    const o = {};
    if (lb.n !== undefined && lb.n !== null && lb.n !== '') o.n = String(lb.n);
    if (lb.brk) o.brk = true;
    if (!Object.keys(o).length) return;
    pg.lb = pg.lb || {};
    (pg.lb[box] = pg.lb[box] || {})[i] = o;
  };

  // The number of a line: its own, or counted on from the last one given before it.
  Model.lineNumber = function (project, label, box, i) {
    const pg = project.pages[label];
    const m = pg && pg.lb && pg.lb[box];
    if (m) {
      for (let k = i; k >= 0; k--) {
        if (m[k] && m[k].n !== undefined) {
          if (k === i) return m[k].n;
          const num = parseInt(m[k].n, 10);
          if (String(num) === m[k].n) return String(num + (i - k));
          break;
        }
      }
    }
    return String(i + 1);
  };

  const LB_ATTRS = (a) => ({ n: (/\bn="([^"]*)"/.exec(a) || [])[1], brk: /\bbreak="no"/.test(a) });

  // Lines saved earlier may hold pasted <lb/> tags at their start or end, which were then
  // exported twice. Such a tag only says what the line's own break is: keep that, drop the tag.
  Model.absorbLb = function (pg) {
    for (const [box, lines] of Object.entries(pg.boxes || {})) {
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!l || l.indexOf('<lb') < 0) continue;
        const lead = /^((?:<x-marker\b[^>]*\/>)*)\s*<lb\b([^>]*)\/>/.exec(l);
        if (lead) {
          const lb = LB_ATTRS(lead[2]);
          lines[i] = lead[1] + l.slice(lead[0].length);
          Model.setLb(pg, box, i, lb);
          if (i > 0 && lines[i - 1]) {
            if (lb.brk) lines[i - 1] = lines[i - 1].replace(/\s+$/, '');
            else if (!/[\s|।॥]$/.test(lines[i - 1])) lines[i - 1] += ' ';
          }
        }
        const tail = /\s*<lb\b([^>]*)\/>\s*$/.exec(lines[i]);
        if (tail && i + 1 < lines.length) {
          const kept = lines[i].slice(0, tail.index);
          lines[i] = kept + (!/break="no"/.test(tail[1]) && (/\s/.test(tail[0][0]) || !/[|।॥]$/.test(kept)) ? ' ' : '');
          Model.setLb(pg, box, i + 1, LB_ATTRS(tail[1]));
        }
      }
    }
  };

  /* ---------- folio mapping ---------- */

  // How the sides are numbered: 'r' or 'v' for folios (1r, 1v, 2r…), starting on that side; 'p' when each
  // side has its own number, as pages do (1, 2, 3…).
  Model.byPage = (folios) => folios && folios.startSide === 'p';

  // Folios missing from the manuscript, e.g. "7, 12-14, 20v": {set: Set('7r','7v',…,'20v'), bad: [tokens]}
  // With page numbers, "7, 12-14" are pages, and a side such as 20v means nothing.
  Model.parseMissing = function (text, byPage) {
    const set = new Set(), bad = [];
    for (const tok of String(text || '').split(/[\s,;]+/).filter(Boolean)) {
      let m;
      if (byPage) {
        if ((m = /^(\d+)-(\d+)$/.exec(tok))) { for (let f = parseInt(m[1], 10); f <= parseInt(m[2], 10); f++) set.add(String(f)); } else if ((m = /^(\d+)$/.exec(tok))) set.add(String(parseInt(m[1], 10))); else bad.push(tok);
        continue;
      }
      if ((m = /^(\d+)-(\d+)$/.exec(tok))) {
        for (let f = parseInt(m[1], 10); f <= parseInt(m[2], 10); f++) set.add(f + 'r').add(f + 'v');
      } else if ((m = /^(\d+)$/.exec(tok))) {
        const f = parseInt(m[1], 10);
        set.add(f + 'r').add(f + 'v');
      } else if ((m = /^(\d+)([rv])$/i.exec(tok))) {
        set.add(parseInt(m[1], 10) + m[2].toLowerCase());
      } else bad.push(tok);
    }
    return { set, bad };
  };

  // Ordered list of folio sides: [{key, label, pdfPage, half}]. Folios that are missing from
  // the manuscript are skipped when the PDF pages are numbered.
  Model.entries = function (project) {
    const f = project.folios;
    const n = (project.pdf && project.pdf.pages) || 0;
    const sides = f.sidesPerPage === 2 ? 2 : 1;
    const byPage = Model.byPage(f);
    const missing = Model.parseMissing(f.missing, byPage).set;
    let side = f.startSide === 'v' ? 1 : 0;
    const nextLabel = () => {
      for (;;) {
        const label = byPage ? String(f.startNo + side) : (f.startNo + Math.floor(side / 2)) + (side % 2 ? 'v' : 'r');
        side++;
        if (!missing.has(label)) return label;
      }
    };
    const out = [];
    for (let p = 1; p <= n; p++) {
      for (let h = 0; h < sides; h++) {
        const key = p + ':' + h;
        const ov = f.overrides[key];
        const auto = p < f.firstPage ? 'p' + p + (sides === 2 ? (h ? 'b' : 'a') : '') : nextLabel();
        const custom = ov !== undefined && ov !== '';
        out.push({ key, pdfPage: p, half: sides === 2 ? h : null, split: sides === 2 ? Model.splitOf(f) : null, label: custom ? ov : auto, custom });
      }
    }
    // pages that have data but no longer map to any PDF page (e.g. after changing the mapping) stay reachable
    const seen = new Set(out.map((e) => e.label));
    for (const label of Object.keys(project.pages)) {
      if (!seen.has(label) && Model.pageHasContent(project.pages[label])) out.push({ key: 'orphan:' + label, pdfPage: null, half: null, label, orphan: true });
    }
    return out;
  };

  // The value of <pb n="…">: 5v stays 5v, or 0005_2 if the transcription came in that form.
  Model.pbValue = function (project, label) {
    const w = project.folios.pbWidth;
    const m = w && /^(\d+)([rv])$/.exec(label);
    return m ? m[1].padStart(w, '0') + '_' + (m[2] === 'r' ? '1' : '2') : label;
  };

  /* ---------- pages ---------- */

  /* ---------- proofreading ----------
     settings.proofLevels: what each level of proofreading checks, from the first. pg.level: how far the folio side's
     text has got, as <pb level="…"/> has it: 'ocr', recognised by a program and not yet read, or 'proofN', read to
     level N; none, not stated. */
  Model.DEFAULT_PROOF = [
    'First reading: the letters against the scan',
    'Second reading: punctuation, numbers, line and folio breaks',
    'Third reading: the markup (additions, deletions, notes, paragraphs, verses)',
    'Final reading',
  ];
  Model.OCR_WORDS = 'Text recognised by a program (OCR), not yet proofread';
  // the states a folio side can be given, for a selector: {value, label}, from not stated through OCR to the last level
  Model.levelOptions = (levels) => [{ value: '', label: 'Not stated' }, { value: 'ocr', label: 'OCR: recognised, not yet read' }]
    .concat(levels.map((d, i) => ({ value: 'proof' + (i + 1), label: 'Level ' + (i + 1) + ': ' + d })));
  Model.proofLevels = (p) => (Array.isArray(p.settings.proofLevels) ? p.settings.proofLevels : String(p.settings.proofLevels || '').split('\n')).map((s) => String(s).trim()).filter(Boolean);
  // -> '' | 'ocr' | 'proofN', N within the levels there are
  Model.levelOf = function (p, label) {
    const pg = p.pages[label], v = (pg && pg.level) || '';
    if (v === 'ocr') return 'ocr';
    const m = /^proof(\d+)$/.exec(v);
    return m && +m[1] > 0 ? 'proof' + Math.min(+m[1], Math.max(1, Model.proofLevels(p).length)) : '';
  };
  // the level of proofreading reached, 1…; 0 when not proofread (from OCR, or not stated)
  Model.proofOf = function (p, label) {
    const m = /^proof(\d+)$/.exec(Model.levelOf(p, label));
    return m ? +m[1] : 0;
  };
  Model.setLevel = function (p, label, v) {
    const pg = Model.page(p, label);
    if (v) pg.level = v; else delete pg.level;
  };
  /* The folio side's state in words: {short} for a list ('OCR', 'proof 2'), {badge} for a badge, {long} for a
     sentence; null when not stated */
  Model.levelWords = function (p, label) {
    const v = Model.levelOf(p, label);
    if (!v) return null;
    if (v === 'ocr') return { ocr: true, short: 'OCR', badge: 'OCR', long: Model.OCR_WORDS };
    const levels = Model.proofLevels(p), n = +v.slice(5);
    return { ocr: false, short: 'proof ' + n, badge: 'proofread · level ' + n, long: 'Proofread to level ' + n + ' of ' + levels.length + (levels[n - 1] ? ' (' + levels[n - 1] + ')' : '') };
  };
  // the folio sides with text, by the level they have reached: counts[0] are the ones not proofread, ocr of them from OCR
  Model.proofSummary = function (p) {
    const levels = Model.proofLevels(p);
    const counts = new Array(levels.length + 1).fill(0);
    let total = 0, ocr = 0;
    for (const [label, pg] of Object.entries(p.pages)) {
      if (!Model.pageHasContent(pg)) continue;
      total++;
      counts[Model.proofOf(p, label)]++;
      if (Model.levelOf(p, label) === 'ocr') ocr++;
    }
    return { levels, counts, total, ocr };
  };
  /* "proofread to level 2 of 4 (Second reading: …) on all 143 folio sides", or by level, with the sides not yet read
     and how many of those are from OCR; '' when nothing is stated */
  Model.proofSentence = function (p) {
    const { levels, counts, total, ocr } = Model.proofSummary(p);
    if (!total) return '';
    const sides = (c) => c + (c === 1 ? ' folio side' : ' folio sides');
    // every side of a witness: "all 143 folio sides", or of a witness of one side "its one folio side" (not "all 1")
    const all = (c) => (c === 1 ? 'its one folio side' : 'all ' + sides(c));
    if (counts[0] === total) return ocr ? 'text from OCR, not yet proofread, on ' + (ocr === total ? all(total) : ocr + ' of ' + sides(total)) : '';
    const at = (n) => 'level ' + n + ' of ' + levels.length + (levels[n - 1] ? ' (' + levels[n - 1] + ')' : '');
    const done = counts.map((c, n) => [n, c]).filter(([n, c]) => n > 0 && c > 0).reverse();
    if (done.length === 1 && !counts[0]) return 'proofread to ' + at(done[0][0]) + ' on ' + all(total);
    const rest = counts[0] ? '; ' + sides(counts[0]) + ' not yet' + (ocr === counts[0] ? ', text from OCR' : ocr ? ', ' + ocr + ' of them text from OCR' : '') : '';
    return 'proofread to ' + done.map(([n, c], i) => (i ? 'level ' + n : at(n)) + ' on ' + (i ? sides(c) : c + ' of ' + sides(total))).join(', ') + rest;
  };

  Model.page = function (project, label) {
    if (!project.pages[label]) project.pages[label] = { boxes: {} };
    const pg = project.pages[label];
    pg.boxes = pg.boxes || {};
    return pg;
  };

  Model.pageLayout = (project, label) => (project.pages[label] && project.pages[label].layout) || project.layout.type;

  /* The way a manuscript's lines run, named as CSS names writing modes: across, one row under another
     ('horizontal-tb'), or down, in columns from right to left ('vertical-rl': Chinese, Japanese, Korean) or from left
     to right ('vertical-lr': Mongolian, Manchu, ʼPhags-pa). project.layout.direction where the editor chose one, else
     the way the manuscript's script (meta.script, as ja-Jpan) is written. The typing area keeps one line to a row; the
     scan's guide, the line strips of a block and the calibration's line divisions follow the direction. */
  Model.DIRECTIONS = ['horizontal-tb', 'vertical-rl', 'vertical-lr'];
  const COLUMNS_RL = new Set(['Hani', 'Hans', 'Hant', 'Jpan', 'Hira', 'Kana', 'Hrkt', 'Kore', 'Hang', 'Bopo', 'Nshu', 'Tang', 'Kits', 'Kitl']);
  const COLUMNS_LR = new Set(['Mong', 'Phag']);
  Model.scriptDirection = function (tag) {
    const t = String(tag || ''), m = t.match(/^[a-zA-Z]{2,3}-([A-Z][a-z]{3})\b/);
    const sc = m ? m[1] : (ME.Langs && /^[a-z]{2,3}$/.test(t) ? ME.Langs.ownScript(t) : '');
    return COLUMNS_RL.has(sc) ? 'vertical-rl' : COLUMNS_LR.has(sc) ? 'vertical-lr' : 'horizontal-tb';
  };
  Model.direction = function (project) {
    const d = project && project.layout && project.layout.direction;
    return Model.DIRECTIONS.includes(d) ? d : Model.scriptDirection(project && project.meta && project.meta.script);
  };
  Model.vertical = (project) => Model.direction(project) !== 'horizontal-tb';
  /* A manuscript whose script is written from right to left (meta.script: Arabic, Hebrew, Syriac, Thaana, N'Ko,
     Samaritan, Mandaic and the others publish.js sets right to left): its lines run from right to left in the typing
     area (dir="rtl" on each), where ← and → move the caret as they point. */
  Model.RTL = new Set(['Arab', 'Hebr', 'Syrc', 'Thaa', 'Nkoo', 'Samr', 'Mand', 'Adlm', 'Rohg', 'Yezi', 'Mend', 'Phnx', 'Armi', 'Palm', 'Nbat', 'Hatr', 'Sarb', 'Narb', 'Avst', 'Prti', 'Phli', 'Phlp', 'Mani', 'Sogd', 'Sogo', 'Ougr', 'Elym', 'Chrs', 'Lydi', 'Mero', 'Merc', 'Khar', 'Cprt', 'Hung', 'Orkh']);
  Model.scriptRtl = function (tag) {
    const t = String(tag || ''), m = t.match(/^[a-zA-Z]{2,3}-([A-Z][a-z]{3})\b/);
    const sc = m ? m[1] : (ME.Langs && /^[a-z]{2,3}$/.test(t) ? ME.Langs.ownScript(t) : '');
    return Model.RTL.has(sc);
  };
  Model.rtl = (project) => !Model.vertical(project) && Model.scriptRtl(project && project.meta && project.meta.script);

  Model.lineCount = function (project, label, box) {
    const pg = project.pages[label];
    const b = box === 'gloss' ? 'main' : box;
    const n = (pg && pg.lines && pg.lines[b]) || project.layout.lines[b] || DEFAULT_LINES[b] || 8;
    return Math.max(1, n | 0);
  };

  Model.boxLines = function (project, label, box) {
    const pg = Model.page(project, label);
    const n = Model.lineCount(project, label, box);
    const arr = pg.boxes[box] || (pg.boxes[box] = []);
    while (arr.length < n) arr.push('');
    return arr;
  };

  Model.pageHasContent = function (pg) {
    if (!pg || !pg.boxes) return false;
    return Object.values(pg.boxes).some((lines) => lines.some((l) => ME.TEI.hasContent(l)));
  };

  Model.pageProgress = function (project, label) {
    const pg = project.pages[label];
    if (!pg) return 0;
    const type = Model.pageLayout(project, label);
    let total = 0, filled = 0;
    for (const box of LAYOUTS[type].boxes) {
      const n = Model.lineCount(project, label, box);
      total += n;
      const arr = pg.boxes[box] || [];
      for (let i = 0; i < n; i++) if (ME.TEI.hasContent(arr[i])) filled++;
    }
    return total ? filled / total : 0;
  };

  /* ---------- geometry ---------- */

  function slotOf(entry) { return entry && entry.half ? String(entry.half) : '0'; }

  // Calibrated regions (page-normalised [x,y,w,h]) for a folio side, or null.
  Model.regions = function (project, entry) {
    const pg = project.pages[entry.label];
    if (pg && pg.regions) return pg.regions;
    return project.layout.regions[slotOf(entry)] || null;
  };

  Model.setRegions = function (project, entry, regions, scope) {
    if (scope === 'page') { Model.page(project, entry.label).regions = regions; return; }
    project.layout.regions[slotOf(entry)] = regions;
    // a project-wide calibration replaces per-folio ones of the same slot
    for (const e of Model.entries(project)) {
      if (slotOf(e) === slotOf(entry) && project.pages[e.label]) delete project.pages[e.label].regions;
    }
  };

  /* Where a folio side lies on a PDF page that shows two: the upper and the lower half (pothis photographed two to a
     page), or the left and the right half of an opening (a codex, the first side on the left), or the right and the
     left (a book read from the right, as East Asian books: the first side on the right). folios.halves 'tb' | 'lr' |
     'rl'. */
  Model.SPLITS = ['tb', 'lr', 'rl'];
  Model.splitOf = (folios) => (Model.SPLITS.includes(folios && folios.halves) ? folios.halves : 'tb');
  Model.halfName = (entry) => (entry.split === 'lr' ? ['left', 'right'] : entry.split === 'rl' ? ['right', 'left'] : ['upper', 'lower'])[entry.half ? 1 : 0];
  Model.defaultLeaf = function (entry) {
    if (entry && entry.half !== null && entry.half !== undefined) {
      if (entry.split === 'lr') return [entry.half * 0.5, 0, 0.5, 1];
      if (entry.split === 'rl') return [(1 - entry.half) * 0.5, 0, 0.5, 1];
      return [0, entry.half * 0.5, 1, 0.5];
    }
    return [0, 0, 1, 1];
  };

  // Default block rectangles inside the leaf (leaf-normalised).
  Model.defaultBoxes = function (type, lines) {
    const mx = 0.075, my = 0.09;
    const X = mx, Y = my, W = 1 - 2 * mx, H = 1 - 2 * my;
    const c = 0.78; // a commentary line is ~78% of a main-text line
    const gap = 0.025;
    if (type === 'tripatha') {
      const avail = H - 2 * gap;
      const unit = avail / (c * lines.top + lines.main + c * lines.bottom);
      const ht = c * lines.top * unit, hm = lines.main * unit, hb = c * lines.bottom * unit;
      return { top: [X, Y, W, ht], main: [X, Y + ht + gap, W, hm], bottom: [X, Y + ht + gap + hm + gap, W, hb] };
    }
    if (type === 'columns') {
      const gap = 0.05, cw = (W - gap) / 2;
      return { main: [X, Y, cw, H], col2: [X + cw + gap, Y, cw, H] };
    }
    if (type === 'pancapatha' || type === 'glossed') {
      // the central column, between the two inner rules, holds the top block, the main text and the bottom block;
      // the left and right columns run the full height beside it, out to the edges of the leaf: a pañcapāṭha
      // has no margin beyond its side blocks (nothing is written there)
      const avail = H - 2 * gap;
      const unit = avail / (c * lines.top + lines.main + c * lines.bottom);
      const ht = c * lines.top * unit, hm = lines.main * unit, hb = c * lines.bottom * unit;
      const side = 0.17, gx = 0.015;
      const cx = side + gx, cw = 1 - 2 * side - 2 * gx;
      const ym = Y + ht + gap;
      return {
        top: [cx, Y, cw, ht], bottom: [cx, ym + hm + gap, cw, hb],
        left: [0, Y, side, H], main: [cx, ym, cw, hm], right: [1 - side, Y, side, H],
      };
    }
    return { main: [X, Y, W, H] };
  };

  // Everything the editor needs to lay out a folio side.
  Model.geometry = function (project, entry, pageSize) {
    const label = entry.label;
    const type = Model.pageLayout(project, label);
    const lines = {};
    for (const b of LAYOUTS[type].boxes) lines[b] = Model.lineCount(project, label, b);
    const reg = Model.regions(project, entry);
    const leaf = (reg && reg.leaf) || Model.defaultLeaf(entry);
    const pw = (pageSize && pageSize.width) || 1000, ph = (pageSize && pageSize.height) || 400;
    const aspect = (leaf[2] * pw) / (leaf[3] * ph);
    const defaults = Model.defaultBoxes(type, lines);
    const boxes = {};
    let calibrated = false;
    for (const b of LAYOUTS[type].boxes) {
      if (b === 'gloss') continue;
      const r = reg && reg.boxes && reg.boxes[b];
      if (r) {
        calibrated = true;
        boxes[b] = [(r[0] - leaf[0]) / leaf[2], (r[1] - leaf[1]) / leaf[3], r[2] / leaf[2], r[3] / leaf[3]];
      } else {
        boxes[b] = defaults[b];
      }
    }
    return { type, lines, leaf, aspect, boxes, calibrated, regions: reg, gloss: !!LAYOUTS[type].gloss, sides: !!LAYOUTS[type].sides };
  };

  /* What recognition's segmenter found on a side, as it lies on the page (the page's own fractions, of the page as it
     was turned when it was read: rotation): each line it read, its outline and baseline, with its block and number;
     and each block, the rectangle round its lines' outlines (as recognition gives a side its blocks). From the cut each
     proposed line keeps (pg.proposed[box][i].cut: b baseline, o outline, r the render, v a column), accepted or not;
     a line typed or brought in has none. -> {lines: [{box, i, outline, baseline, vertical, accepted, rotation}],
     blocks: [{box, rect, rotation}]}, both empty where nothing was found here. Shown over the scan by View ›
     Segmenter's lines, so that a misread line can be told from a line cut wrongly. */
  Model.foundLines = function (project, entry) {
    const pg = project && entry && project.pages[entry.label], lines = [], blocks = [];
    for (const [box, rows] of Object.entries((pg && pg.proposed) || {})) {
      const mine = [];
      for (const [i, pr] of Object.entries(rows || {})) {
        const cut = pr && pr.cut, r = cut && cut.r;
        if (!r || !r.vw || !r.vh || !r.rect || !(cut.o && cut.o.length > 2)) continue;
        const at = (q) => [r.rect[0] + q[0] / r.vw, r.rect[1] + q[1] / r.vh];
        const line = { box, i: +i, outline: cut.o.map(at), baseline: (cut.b || []).map(at), vertical: !!cut.v, accepted: !!pr.accepted, rotation: r.rotation || 0 };
        lines.push(line);
        mine.push(line);
      }
      for (const rot of [...new Set(mine.map((l) => l.rotation))]) {
        const pts = mine.filter((l) => l.rotation === rot).flatMap((l) => l.outline), xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
        blocks.push({ box, rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)], rotation: rot });
      }
    }
    lines.sort((a, b) => (a.box === b.box ? a.i - b.i : a.box < b.box ? -1 : 1));
    return { lines, blocks };
  };

  // Page-normalised rectangle of line `i` of `box`, for the reading guide on the PDF.
  /* Where line i of a block is on the page, [x, y, w, h] page-normalised; null where nothing is known of the page.
     Before the blocks are drawn, a guess: the standard block inside the leaf (the leaf is found on the scan when a
     transcription is made); the rect then carries guessed: true, and the guide on the scan shows it fainter. A column
     (a manuscript whose lines run down, Model.direction, or a line recognition found as a column) carries vertical:
     true: the guide is padded beside it and follows the letter down it. */
  Model.lineRect = function (project, entry, box, i) {
    // a line recognition found: its own outline, as it lies on the page (the render it was found on says where)
    const pg = project.pages[entry.label];
    const cut = pg && pg.proposed && pg.proposed[box] && pg.proposed[box][i] && pg.proposed[box][i].cut;
    if (cut && cut.r && cut.r.vw && cut.r.vh && !cut.r.rotation && cut.o && cut.o.length > 2) {
      const xs = cut.o.map((q) => q[0]), ys = cut.o.map((q) => q[1]), R = cut.r.rect;
      const x0 = Math.min(...xs), y0 = Math.min(...ys);
      const out = [R[0] + x0 / cut.r.vw, R[1] + y0 / cut.r.vh, (Math.max(...xs) - x0) / cut.r.vw, (Math.max(...ys) - y0) / cut.r.vh];
      if (cut.v) out.vertical = true;
      return out;
    }
    const reg = Model.regions(project, entry);
    if (!reg || !reg.leaf) return null;
    const type = Model.pageLayout(project, entry.label);
    const key = box === 'gloss' ? 'main' : box;
    let r = reg.boxes && reg.boxes[key], guessed = false;
    if (!r) {
      const lines = {};
      for (const b of LAYOUTS[type].boxes) lines[b] = Model.lineCount(project, entry.label, b);
      const d = Model.defaultBoxes(type, lines)[key], L = reg.leaf;
      if (!d) return null;
      r = [L[0] + d[0] * L[2], L[1] + d[1] * L[3], d[2] * L[2], d[3] * L[3]];
      guessed = true;
    }
    const n = Model.lineCount(project, entry.label, box);
    const out = Model._lineOf(type, box, r, n, i, Model.direction(project));
    if (guessed) out.guessed = true;
    return out;
  };
  // line i of n in the block r: a row, top to bottom; or a column, from the right (vertical-rl) or the left
  // (vertical-lr), an interlinear gloss to the right of its line, where a gloss to a column is written
  Model._lineOf = function (type, box, r, n, i, dir) {
    if (dir === 'vertical-rl' || dir === 'vertical-lr') {
      const col = r[2] / n, x = r[0] + (dir === 'vertical-rl' ? n - 1 - i : i) * col;
      const out = type !== 'interlinear' ? [x, r[1], col, r[3]] : box === 'gloss' ? [x + col * 0.58, r[1], col * 0.42, r[3]] : [x, r[1], col * 0.62, r[3]];
      out.vertical = true;
      return out;
    }
    if (LAYOUTS[type] && LAYOUTS[type].gloss && (box === 'main' || box === 'gloss')) {
      const row = r[3] / n;
      return box === 'gloss' ? [r[0], r[1] + i * row, r[2], row * 0.42] : [r[0], r[1] + i * row + row * 0.38, r[2], row * 0.62];
    }
    return [r[0], r[1] + (i * r[3]) / n, r[2], r[3] / n];
  };

  /* ---------- streams ---------- */

  Model.streamOfBox = function (type, box) {
    return LAYOUTS[type].streams.find((s) => s.boxes.includes(box));
  };

  // Stored lines of a stream that come before (box, line) on folio `label`, in reading order.
  Model.linesBefore = function (project, label, box, lineIdx) {
    const type = Model.pageLayout(project, label);
    const stream = Model.streamOfBox(type, box);
    const out = [];
    for (const e of Model.entries(project)) {
      const pg = project.pages[e.label];
      const t = Model.pageLayout(project, e.label);
      const s = LAYOUTS[t].streams.find((x) => x.key === stream.key);
      if (e.label === label) {
        for (const b of s.boxes) {
          const n = Model.lineCount(project, e.label, b);
          const arr = (pg && pg.boxes[b]) || [];
          for (let i = 0; i < n; i++) {
            if (b === box && i === lineIdx) return out;
            out.push(arr[i] || '');
          }
        }
        return out;
      }
      if (!pg || !s) continue;
      for (const b of s.boxes) {
        const n = Model.lineCount(project, e.label, b);
        const arr = pg.boxes[b] || [];
        for (let i = 0; i < n; i++) out.push(arr[i] || '');
      }
    }
    return out;
  };

  // State of open structures (quote / p / lg) at the end of a list of stored lines.
  Model.openState = function (lines) {
    const st = { quote: null, p: null, lg: null, lastIds: { p: null, lg: null } };
    const re = /<x-marker\b([^>]*)\/>/g;
    for (const l of lines) {
      if (!l || l.indexOf('x-marker') < 0) continue;
      let m;
      while ((m = re.exec(l))) {
        const a = {};
        m[1].replace(/([\w:-]+)="([^"]*)"/g, (_, k, v) => { a[k] = v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); });
        switch (a.type) {
          case 'q-start': st.quote = a; break;
          case 'q-end': st.quote = null; break;
          case 'p-start': st.p = a; st.lg = null; st.lastIds.p = a.id || st.lastIds.p; break;
          case 'p-end': st.p = null; st.lg = null; break;
          case 'lg-start': st.lg = a; st.lastIds.lg = a.id || st.lastIds.lg; break;
          case 'lg-end': st.lg = null; break;
          default:
        }
      }
    }
    return st;
  };

  ME.Model = Model;
})(window.ME);
