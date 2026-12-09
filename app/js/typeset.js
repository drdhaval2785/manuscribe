'use strict';
/* The print edition as a PDF, made in the browser: no TeX, nothing to install, nothing sent anywhere. HarfBuzz shapes
   the text in the edition's font, and this lays it out as the print page in the browser does (PrintHTML): a title
   page with the conspectus, the commentaries and the principles, then each block of the edited text, the layers of a
   layered edition set in with their [abbreviations], the lines numbered down each page, and under it, on each page,
   the apparatus of the lines on that page, in series: A variants, B testimonia, C singular readings, D spelling,
   E reasons. A line goes to the next page if it and its notes do not fit. */
(function (ME) {
  const T = {};
  const A4 = { w: 595.28, h: 841.89 };
  T.DEFAULTS = { size: 12, lead: 19, appSize: 8.6, appLead: 11.4, small: 9, top: 62, bottom: 58, inner: 64, outer: 58, every: 5 };

  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const segmenter = (() => { try { return new Intl.Segmenter('sa', { granularity: 'grapheme' }); } catch (e) { return null; } })();
  const graphemes = (s) => (segmenter ? [...segmenter.segment(s)].map((x) => x.segment) : Array.from(s));

  /* ---------- paragraphs ---------- */

  // An atom: {t, size, rise, gap (space before it, in points), mark?}; a paragraph is a list of atoms.
  function makeLayout(font) {
    const textWidth = (text, size) => font.width(text, { lang: 'sa' }) * size / font.upem;
    const bare = (a) => {
      const markers = (a.inline || []).filter((m) => m.sup).slice().sort((x, y) => x.at - y.at);
      if (!markers.length) return textWidth(a.t, a.size);
      let width = 0, at = 0;
      for (const marker of markers) {
        width += textWidth(a.t.slice(at, marker.at), a.size);
        at = marker.at;
      }
      return width + textWidth(a.t.slice(at), a.size);
    };
    // a word's note markers ride on it, raised and small, and are never parted from it
    const supSize = (a) => a.size * 0.62;
    const endMarkerWidth = (a, s) => font.width(s) * supSize(a) / font.upem + a.size * 0.04;
    const inlineAdvance = (a, s) => font.width(s) * supSize(a) / font.upem + a.size * 0.12;
    const inlineWidth = (a) => (a.inline || []).filter((m) => m.sup).reduce((w, m) => w + inlineAdvance(a, m.sup), 0);
    const supW = (a) => (a.sup ? endMarkerWidth(a, a.sup) : 0) + inlineWidth(a);
    const width = (a) => bare(a) + supW(a);
    const space = (size) => font.width(' ') * size / font.upem;
    // a word too long for the line is broken between letters, with a hyphen
    function split(a, w) {
      const parts = [];
      let cur = '', start = 0, pos = 0;
      const markerWidth = (from, to) => {
        const marks = (a.inline || []).filter((m) => m.sup && ((m.at > from && m.at <= to) || (from === 0 && m.at === 0)));
        return marks.reduce((n, m) => n + inlineAdvance(a, m.sup), 0)
          + (to === a.t.length ? supW(Object.assign({}, a, { inline: [] })) : 0);
      };
      for (const g of graphemes(a.t)) {
        const end = pos + g.length;
        if (cur && bare(Object.assign({}, a, { t: cur + g + '-' })) + markerWidth(start, end) > w) {
          parts.push({ t: cur + '-', from: start, to: pos });
          cur = g; start = pos;
        } else cur += g;
        pos = end;
      }
      parts.push({ t: cur, from: start, to: pos });
      return parts.map((p, i) => {
        const entryAt = (a.entryAt || []).filter((e) => (e.at > p.from && e.at <= p.to) || (p.from === 0 && e.at === 0));
        const entries = entryAt.map((e) => e.i);
        const endEntries = (a.endEntries || []).filter((ei) => entries.includes(ei));
        const inline = (a.inline || []).map((m) => {
          const own = m.entries.filter((ei) => entries.includes(ei));
          return own.length ? Object.assign({}, m, { at: m.at - p.from, entries: own, sup: Array(own.length).fill('88').join(',') }) : null;
        }).filter(Boolean);
        return Object.assign({}, a, {
          t: p.t, gap: i ? 0 : a.gap, cont: i > 0, entries, entryAt, endEntries, inline,
          sup: endEntries.length ? Array(endEntries.length).fill('88').join(',') : undefined,
        });
      });
    }
    /* -> [{atoms: [{...a, x, w}], end: bool (last of the paragraph), natural}] */
    function lines(atoms, w, justify) {
      const out = [];
      let cur = [], x = 0;
      const flush = (last) => {
        if (!cur.length) return;
        const natural = x;
        const gaps = cur.slice(1).filter((a) => a.gap > 0).length;
        const extra = w - natural;
        if (justify && !last && gaps && extra > 0 && extra / gaps < 3 * space(cur[0].size)) {
          let shift = 0;
          for (let i = 0; i < cur.length; i++) { if (i && cur[i].gap > 0) shift += extra / gaps; cur[i].x += shift; }
        }
        out.push({ atoms: cur, end: last, natural });
        cur = []; x = 0;
      };
      for (let a of atoms) {
        let aw = width(a);
        const pieces = aw > w ? split(a, w) : [a];
        for (const p of pieces) {
          aw = width(p);
          const gap = cur.length ? p.gap : 0;
          if (cur.length && x + gap + aw > w + 0.01) { flush(false); }
          const g = cur.length ? p.gap : 0;
          cur.push(Object.assign({}, p, { x: x + g, w: aw }));
          x += g + aw;
        }
      }
      flush(true);
      return out;
    }
    // atoms from text: words, with the size and a space between them
    const words = (text, size, extra) => String(text).split(/ +/).filter(Boolean).map((t, i) => Object.assign({ t, size, rise: 0, gap: i ? space(size) : 0 }, extra));
    // atoms from a printed apparatus entry, with its <sup> as raised small atoms
    const rich = (html, size) => {
      const out = [];
      const re = /<sup>([^<]*)<\/sup>/g;
      let last = 0, m;
      const push = (t, sup) => {
        const parts = t.split(/( +)/);
        for (const part of parts) {
          if (!part) continue;
          if (/^ +$/.test(part)) { out.pendingGap = true; continue; }
          out.push({ t: part, size: sup ? size * 0.7 : size, rise: sup ? size * 0.35 : 0, gap: out.length && (out.pendingGap || !sup) && !(out.glue) ? (out.pendingGap ? space(size) : 0) : 0 });
          out.pendingGap = false;
        }
      };
      while ((m = re.exec(html))) { push(html.slice(last, m.index), false); push(m[1], true); last = m.index + m[0].length; }
      push(html.slice(last), false);
      return out;
    };
    return { lines, words, rich, width, space, bare, supSize, inlineAdvance, inlineWidth };
  }

  /* ---------- the edited text of a block ---------- */

  /* The block's text as words. Each entry is anchored after its lemma (an omission or addition, after the word
     before it), and the word there carries the entry and, if notes are keyed by markers, its number. */
  function blockWords(ed, b, size, L, markers) {
    const { text: raw, anchors, unsure, quotes } = ME.Apparatus.anchors(b);
    const text = raw.replace(/\s/g, ' ');
    const atoms = [];
    const re = /\S+/g;
    let m;
    while ((m = re.exec(text))) atoms.push({ t: m[0].normalize('NFC'), size, rise: 0, gap: atoms.length ? L.space(size) : 0, from: m.index, to: m.index + m[0].length, entries: [], entryAt: [], endEntries: [], inline: [] });
    for (const an of anchors) {
      let a;
      if (!an.empty) a = atoms.find((x) => x.from < an.at && x.to >= an.at);
      if (!a) a = atoms.filter((x) => x.to <= an.start).pop() || atoms.find((x) => x.from >= an.start) || atoms[atoms.length - 1];
      if (!a) continue;
      a.entries.push(an.i);
      const at = Math.max(0, Math.min(a.t.length, an.at - a.from));
      a.entryAt.push({ i: an.i, at });
      if (markers && markers.has(an.i)) {
        if (at < a.t.length) {
          let m = a.inline.find((x) => x.at === at);
          if (!m) { m = { at, entries: [], sup: '' }; a.inline.push(m); }
          m.entries.push(an.i);
          m.sup = (m.sup ? m.sup + ',' : '') + '88';
        } else {
          a.endEntries.push(an.i);
          a.sup = (a.sup ? a.sup + ',' : '') + '88';
        }
      }
    }
    for (const a of atoms) { a.unsure = unsure.some(([f, t]) => f < a.to && t > a.from); a.quote = quotes.some((q) => q.from < a.to && q.to > a.from); }
    return atoms;
  }

  /* ---------- the apparatus of a page ---------- */

  const SERIES = [['A', ''], ['B', 'Testimonia: '], ['C', 'Singular readings: '], ['D', 'Spelling: '], ['E', 'Decisions: ']];

  const seriesOf = (ed, b, e) => ME.Apparatus.series(ed, b, e);

  // colours of the print page: the block's reference, and the accent of markers, note numbers and [abbreviations]
  const MUTED = [0.42, 0.35, 0.24], ACCENT = [0.55, 0.16, 0.09], QUOTE = [0.12, 0.31, 0.55]; // quotations in a shade of blue

  // the atoms of one note, as on the print page: its number on the page (or its line), lemma ] readings
  function noteAtoms(ed, note, s, L, size) {
    const { e, line, marker } = note;
    const head = [{ t: String(marker || line), size, rise: 0, gap: 0, mark: 'accent', key: note.unit + '#' + note.ei }];
    let body;
    if (s === 'B') body = (e.lemma || '⌀') + ' ] ' + e.testimonia.map(ME.Layers.formatEvidence).join('; ');
    else if (s === 'E') { const d = e.decision; body = (e.lemma || '⌀') + ' ] ' + [d.type === 'selectio' ? 'chosen' : d.type, d.source, ...(d.reasons || []), d.note].filter(Boolean).join('; '); }
    else body = ME.Apparatus.format(ed, e);
    const atoms = L.rich(body.replace(/‡/g, '[…]'), size);
    if (atoms.length) atoms[0].gap = L.space(size);
    return head.concat(atoms);
  }

  /* ---------- the document ---------- */

  const toPt = (v) => { const m = /^([\d.]+)(mm|in)$/.exec(v); return m ? (m[2] === 'mm' ? (+m[1] * 72) / 25.4 : +m[1] * 72) : 0; };
  const mm = (v) => (v * 72) / 25.4;
  // a layer of a layered edition: set in by its depth, and a little smaller, as on the print page
  const INDENT = [0, 1.4, 2.8, 4.2, 5.4, 6.4, 7.2];
  const SCALE = [1, 0.93, 0.87, 0.82, 0.78, 0.78, 0.78];

  /* The same page as the print page in the browser (PrintHTML): its paper, margins and sizes, its front matter,
     the layers set in with their [abbreviations], the lines numbered down the page (or through the text), and the
     notes of each page at its foot in series, in the order of the blocks. -> {blob, pages, overfull} */
  T.pdf = async function (ed, list, built, options) {
    const PS = ME.PrintHTML.settings(ed);
    const paper = ME.PrintHTML.PAPER[PS.paper] || ME.PrintHTML.PAPER.a4;
    const size = PS.size || 12;
    const o = Object.assign({}, T.DEFAULTS, { size, lead: size * 1.55, appSize: size * 0.72, appLead: size * 0.72 * 1.38, small: size * 0.72, top: mm(20), bottom: mm(18), inner: mm(20), outer: mm(18), every: PS.every === 1 ? 1 : 5 }, options);
    await ME.Shaper.load();
    const fontData = await ME.Publish.font();
    if (!fontData) throw new Error('Manuscribe’s font could not be fetched: connect to the internet once, and it is kept from then on');
    const bytes = fontData.bytes;
    const font = ME.Shaper.font(bytes);
    const L = makeLayout(font);
    const doc = ME.PDFWriter.doc(bytes, { title: ed.title || 'Edition', author: ed.editor || '', subject: ME.Publish.citation(ed), lang: 'sa' }, font);
    const W = toPt(paper.w) || A4.w, H = toPt(paper.h) || A4.h;
    const bodyW = W - o.inner - o.outer;
    let page = null, y = 0, pageNo = 0, overfull = 0, missing = 0;
    const layout = []; // for each page of the edition: its lines and its notes, to check that notes stay with their lines
    const left = () => o.inner;
    const colourOf = (a) => (a.mark === 'unit' || a.mark === 'num' ? MUTED : a.mark === 'accent' ? ACCENT : a.quote ? QUOTE : null);
    // where each note's number and each marker is drawn on this page, to link them both ways
    let marks = [], noteAt = new Map(), wordAt = new Map();
    const draw = (atoms, x0, base, unit) => {
      for (const a of atoms) {
        const drawText = (t, x) => {
          if (!t) return;
          const gl = font.shape(t, { lang: 'sa' });
          missing += gl.filter((g) => g.g === 0).length;
          page.glyphs(gl, x, base - (a.rise || 0), a.size, t, colourOf(a));
        };
        if (a.key) noteAt.set(a.key, { x1: x0 + a.x, x2: x0 + a.x + L.bare(a), y1: base - a.size, y2: base + a.size * 0.25 });
        if (unit && a.entries && a.entries.length) for (const ei of a.entries) if (!wordAt.has(unit + '#' + ei)) wordAt.set(unit + '#' + ei, { x1: x0 + a.x, x2: x0 + a.x + L.bare(a), y1: base - a.size, y2: base + a.size * 0.3 });
        const drawSup = (sup, x, entries) => {
          const ss = L.supSize(a);
          const sx = x + a.size * 0.04;
          page.glyphs(font.shape(sup), sx, base - a.size * 0.38, ss, sup, ACCENT);
          if (unit) marks.push({ keys: (entries || []).map((ei) => unit + '#' + ei), x1: sx - 1, x2: sx + font.width(sup) * ss / font.upem + 1, y1: base - a.size * 0.38 - ss, y2: base - a.size * 0.38 + ss * 0.3 });
          return L.inlineAdvance(a, sup);
        };
        let textAt = 0, x = x0 + a.x;
        const inline = (a.inline || []).filter((m) => m.sup).slice().sort((m, n) => m.at - n.at);
        for (const marker of inline) {
          const text = a.t.slice(textAt, marker.at);
          drawText(text, x);
          x += L.bare({ t: text, size: a.size });
          x += drawSup(marker.sup, x, marker.entries);
          textAt = marker.at;
        }
        const tail = a.t.slice(textAt);
        drawText(tail, x);
        if (a.sup) drawSup(a.sup, x + L.bare({ t: tail, size: a.size }), a.endEntries || a.entries);
        if (a.unsure) page.line(x0 + a.x, base + 2.5, x0 + a.x + L.bare(a), base + 2.5, 0.5, [1.5, 1.2]);
      }
    };
    const header = (title) => {
      if (!title) return;
      const t = L.words(title, o.small);
      const ls = L.lines(t, bodyW * 0.8, false);
      const base = mm(10) + o.small;
      draw(ls[0].atoms, left(), base);
      const nl = L.lines(L.words(String(pageNo), o.small), 60, false)[0];
      draw(nl.atoms, left() + bodyW - nl.natural, base);
      page.line(left(), base + mm(1.5) + 1, left() + bodyW, base + mm(1.5) + 1, 0.4);
    };
    let textLines = 0, pageLines = 0;
    // at the foot of every page, the edition's version and Manuscribe's; for a book, nothing but the text
    const bare = !!(options && options.bare);
    const versions = bare ? null : L.words(ME.Publish.versions(ed), o.small * 0.85);
    const footer = () => {
      if (!versions) return;
      const l = L.lines(versions, bodyW, false)[0];
      draw(l.atoms, left() + (bodyW - l.natural) / 2, H - mm(8));
    };
    const newPage = (title) => { textLines += pageLines; pageLines = 0; page = doc.page(W, H); pageNo++; y = o.top; header(bare ? null : title); footer(); };
    // flowing paragraphs, for the front matter and the additional passages
    const para = (atoms, lead, opts) => {
      const tab = (opts && opts.tab) || 0;
      const ls = L.lines(atoms, bodyW - tab, !(opts && opts.ragged));
      ls.forEach((l, k) => {
        if (y + lead > H - o.bottom) newPage(opts && opts.running);
        if (tab && k === 0 && opts.label) draw(L.lines(opts.label, tab, false)[0].atoms, left(), y + lead * 0.75);
        const x0 = opts && opts.center ? left() + (bodyW - l.natural) / 2 : left() + tab;
        draw(l.atoms, x0, y + lead * 0.75);
        y += lead;
      });
    };
    const gapY = (h) => { y += h; };
    const heading = (t) => { gapY(mm(6)); para(L.words(t, size * 1.1), size * 1.1 * 1.5, { ragged: true }); gapY(mm(2)); };

    // ---- the front matter, as on the print page (not for a book) ----
    if (!bare) {
    newPage(null);
    gapY(mm(45));
    para(L.words(ed.title || 'Edition', size * 2), size * 2 * 1.3, { center: true, ragged: true });
    gapY(mm(4));
    if (ed.editor) { para(L.words('edited by ' + ed.editor, size * 1.05), size * 1.05 * 1.5, { center: true, ragged: true }); gapY(mm(6)); }
    para(L.words(ME.Publish.citation(ed), size * 0.75), size * 0.75 * 1.5, { center: true, ragged: true });
    gapY(mm(14));
    heading('Conspectus siglorum');
    const cs = size * 0.85;
    for (const r of ME.Publish.conspectus(ed, list)) {
      const desc = [[r.place, r.shelfmark || r.title].filter(Boolean).join(', '), r.date, r.script, r.proofing].filter(Boolean).join('; ') || '—';
      para(L.words(desc, cs), cs * 1.55, { ragged: true, tab: cs * 3.4, label: L.words(r.siglum + (r.group ? ' (' + r.group + ')' : ''), cs) });
    }
    const legend = built.some((b) => b.layer && (b.layer.depth || b.layer.abbr)) ? ME.LayerIds.legend(ed).filter((l) => l.abbr) : [];
    if (legend.length) {
      heading(legend.some((l) => !l.depth) ? 'The text and its commentaries' : 'The commentaries');
      for (const l of legend) para(L.words(l.name, cs), cs * 1.55, { ragged: true, tab: cs * 3.4 + Math.max(0, l.depth - 1) * cs * 1.2, label: L.words('[' + l.abbr + ']', cs, { mark: 'accent' }) });
    }
    heading('Editorial principles');
    for (const p of ME.Publish.declaration(ed, built)) { para(L.words(p, cs), cs * 1.5, { running: ed.title }); gapY(mm(2)); }
    }

    // ---- the edition ----
    newPage(ed.title);
    const running = ed.title || '';
    const avail = () => H - o.bottom;
    let notes = []; // on this page: {e, b, line, unit, series, first}
    let bodyLines = []; // to draw at the end of the page: {atoms, base, num, x}
    const footHeight = (ns) => {
      if (!ns.length) return 0;
      let h = 10; // the rule and the space above it
      for (const [s, label] of SERIES) {
        const here = ns.filter((n) => n.series.includes(s));
        if (!here.length) continue;
        let atoms = label ? L.words(label.trim(), o.appSize, { mark: 'label' }) : [];
        let lastUnit = null;
        here.forEach((n, k) => {
          // measured with the number it will have on the page
          const a = noteAtoms(ed, Object.assign({}, n, { first: n.unit !== lastUnit, marker: byMarkers ? ns.indexOf(n) + 1 : null }), s, L, o.appSize);
          lastUnit = n.unit;
          if (atoms.length && a.length) a[0].gap = k || label ? L.space(o.appSize) * 2.2 : 0;
          atoms = atoms.concat(a);
        });
        h += L.lines(atoms, bodyW, true).length * o.appLead + 2;
      }
      return h;
    };
    const finishPage = () => {
      // the notes of a page are numbered from 1 on it, in the order of the text, and the markers with them
      if (byMarkers) {
        const num = new Map();
        notes.forEach((n, i) => { n.marker = i + 1; num.set(n.unit + '#' + n.ei, i + 1); });
        for (const l of bodyLines) for (const a of l.atoms || []) {
          if (!l.unit || !a.entries || !a.entries.length) continue;
          const numbers = (entries) => (entries || []).map((ei) => num.get(l.unit + '#' + ei)).filter(Boolean).join(',') || undefined;
          a.sup = numbers(a.endEntries);
          for (const marker of a.inline || []) marker.sup = numbers(marker.entries);
        }
      }
      marks = []; noteAt = new Map(); wordAt = new Map();
      const rec = { page: pageNo, lines: bodyLines.filter((l) => l.unit).map((l) => l.unit + ':' + l.n), notes: notes.map((n) => n.unit + ':' + n.bline), markers: bodyLines.flatMap((l) => (l.atoms || []).flatMap((a) => [a.sup, ...(a.inline || []).map((m) => m.sup)].filter(Boolean).flatMap((s) => s.split(',').map((x) => l.unit + '#' + x)))), noted: notes.filter((n) => n.marker).map((n) => n.unit + '#' + n.marker), bodyEnd: bodyLines.length ? bodyLines[bodyLines.length - 1].base + o.size * 0.3 : 0, footTop: notes.length ? H - o.bottom - footHeight(notes) + 4 : H - o.bottom, limit: H - o.bottom, numbers: bodyLines.filter((l) => l.num).map((l) => l.num) };
      if (bodyLines.length) layout.push(rec);
      for (const l of bodyLines) {
        draw(l.atoms, left() + (l.x || 0), l.base, l.unit);
        if (l.num) { const n = L.lines(L.words(String(l.num), size * 0.66), 30, false)[0]; draw(n.atoms.map((a) => Object.assign({}, a, { mark: 'num' })), mm(9), l.base); }
      }
      if (notes.length) {
        // the apparatus, from the foot of the page upward, under a rule across the page
        const h = footHeight(notes);
        let fy = H - o.bottom - h + 10;
        page.line(left(), fy - 6, left() + bodyW, fy - 6, 0.4);
        for (const [s, label] of SERIES) {
          const here = notes.filter((n) => n.series.includes(s));
          if (!here.length) continue;
          let atoms = label ? L.words(label.trim(), o.appSize, { mark: 'label' }) : [];
          let lastUnit = null;
          here.forEach((n, k) => {
            const a = noteAtoms(ed, Object.assign({}, n, { first: n.unit !== lastUnit }), s, L, o.appSize);
            lastUnit = n.unit;
            if (atoms.length && a.length) a[0].gap = k || label ? L.space(o.appSize) * 2.2 : 0;
            atoms = atoms.concat(a);
          });
          for (const l of L.lines(atoms, bodyW, true)) { draw(l.atoms, left(), fy + o.appLead * 0.75); fy += o.appLead; }
          fy += 2;
        }
        // a marker leads to its note, and a note's number back to its word in the text
        for (const m of marks) { const t = m.keys.map((k) => noteAt.get(k)).find(Boolean); if (t) page.link(m.x1, m.y1, m.x2, m.y2, page.index, t.y1 - 4); }
        for (const [k, r] of noteAt) { const w = wordAt.get(k); if (w) page.link(r.x1 - 1, r.y1, r.x2 + 1, r.y2, page.index, w.y1 - 6); }
      }
      notes = []; bodyLines = [];
    };
    const room = (extra, extraNotes) => y + extra + footHeight(notes.concat(extraNotes)) <= avail();
    const byMarkers = ME.Apparatus.settings(ed).keys !== 'lines';
    // the number of the next line, as printed in the margin
    const nextLine = () => (PS.lines === 'text' ? textLines : 0) + pageLines + 1;
    const breathe = ME.U.breather(), say = (options && options.onProgress) || (() => {});
    let blockNo = 0;
    for (const b of built) {
      if (await breathe()) say(0.2 + 0.72 * (blockNo / built.length), 'Setting block ' + (blockNo + 1) + ' of ' + built.length);
      blockNo++;
      const depth = Math.min(b.layer ? b.layer.depth : 0, 6);
      const bsize = size * SCALE[depth], blead = bsize * 1.55, indent = size * INDENT[depth];
      const markers = byMarkers ? ME.Apparatus.markers(ed, b) : null;
      const atoms = blockWords(ed, b, bsize, L, markers);
      if (b.layer && b.layer.abbr) { if (atoms.length) atoms[0].gap = L.space(bsize); atoms.unshift({ t: '[' + b.layer.abbr + ']', size: bsize, rise: 0, gap: 0, mark: 'accent', entries: [] }); }
      const abbr = b.layer ? b.layer.abbr || '' : '';
      const note = (ei, bline, line) => ({ e: b.entries[ei], ei, line, bline, marker: markers ? markers.get(ei) : null, unit: b.table.unit, abbr, series: seriesOf(ed, b, b.entries[ei]) });
      const lines = L.lines(atoms, bodyW - indent, true);
      // the block's reference, kept with its first two lines
      const first = lines.slice(0, 2);
      const firstNotes = [];
      first.forEach((l, i) => { for (const a of l.atoms) for (const ei of a.entries || []) firstNotes.push(note(ei, i + 1, nextLine() + i)); });
      // the block's place in the text is all a reader needs: no internal reference is printed above it
      if (!room(size * 0.35 + first.length * blead, firstNotes) && (bodyLines.length || notes.length)) { finishPage(); newPage(running); }
      y += size * 0.35;
      lines.forEach((l, i) => {
        const here = [];
        for (const a of l.atoms) for (const ei of a.entries || []) here.push(note(ei, i + 1, nextLine()));
        if (!room(blead, here) && bodyLines.length) {
          finishPage(); newPage(running);
          if (!room(blead, here)) overfull++;
          for (const n of here) n.line = nextLine();
        }
        const num = nextLine();
        pageLines++;
        bodyLines.push({ atoms: l.atoms, base: y + bsize, num: num % o.every === 0 ? num : null, unit: b.table.unit, n: i + 1, x: indent });
        notes.push(...here.filter((n) => n.series.length));
        y += blead;
      });
      y += bsize * 0.4; // the space after a block, as on the print page
    }
    finishPage();
    // ---- additional passages ----
    const stars = built.flatMap((b) => b.stars);
    if (stars.length) {
      newPage(running);
      heading('Additional passages');
      for (const s of stars) para([{ t: s.id, size: 10, rise: 0, gap: 0, mark: 'unit' }].concat(L.words('(' + s.wits.join(' ') + '): ' + s.text, 10).map((a, i) => (i ? a : Object.assign(a, { gap: 8 })))), 15, { running });
    }
    // ---- the indices chosen, at the back: each from a new page, in columns, the references muted ----
    const ix = ME.Concord ? ME.Concord.indices(built, ME.Concord.wanted(options)) : null;
    if (ix) {
      const is = size * 0.8, ilead = is * 1.45, indent = is * 1.2, gutter = mm(5);
      // items: each an entry's atoms; set down one column, then the next; a line after an entry's first set in
      const columned = (items, cols) => {
        const colW = (bodyW - gutter * (cols - 1)) / cols;
        let col = 0, top = y, deepest = y;
        const next = () => { if (col + 1 < cols) { col++; y = top; } else { newPage(running); col = 0; top = y; } };
        for (const atoms of items) {
          const ls = L.lines(atoms, colW - indent, false);
          if (y > top && y + ls.length * ilead > avail()) next();
          ls.forEach((l, k) => { if (y + ilead > avail()) next(); draw(l.atoms, left() + col * (colW + gutter) + (k ? indent : 0), y + ilead * 0.75); y += ilead; deepest = Math.max(deepest, y); });
        }
        y = deepest;
      };
      const ref = (t) => L.words(t, is * 0.85, { mark: 'unit' }).map((a, i) => (i ? a : Object.assign(a, { gap: is * 0.5 })));
      const entry = (text, r) => L.words(text, is).concat(ref(r));
      const section = (title, items, cols) => { if (!items.length) return; newPage(running); heading(title); columned(items, cols); };
      section('Index of pādas', ix.padas.map((p) => entry(p.pada, p.ref)), 3);
      section('Index of words', ix.words.map((w) => entry(w.word, w.refs.join(', '))), 3);
      section('Index of quotations', ix.quotes.map((q) => entry(q.text, q.ref + (q.work ? ' (' + q.work + (q.n ? ' ' + q.n : '') + ')' : ''))), 2);
      section('Quotations by work', ix.byWork.flatMap((g) => [L.words(g.work || 'Work not named', is, { mark: 'accent' })].concat(g.quotes.map((q) => entry(q.text, q.ref + (q.n ? ' ' + q.n : ''))))), 2);
    }
    const blob = await doc.save();
    return { blob, pages: pageNo, overfull, missing, layout };
  };

  /* Can the direct PDF set these witnesses? Its one font has Devanagari and Latin letters and no others: a text in
     Gujarati, Tamil or any other script goes to the PDF in any script instead. */
  T.fits = function (list) {
    const other = /[^\p{Script=Devanagari}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\s]/u;
    let seen = 0;
    for (const { p } of list || []) {
      if (!p || !p.pages) continue;
      for (const pg of Object.values(p.pages)) for (const box of Object.values(pg.boxes || {})) for (const line of box || []) {
        const t = String(line || '').replace(/<[^>]*>/g, '');
        if (other.test(t)) return false;
        seen += t.length;
        if (seen > 20000) return true;
      }
    }
    return true;
  };

  ME.Typeset = T;
})(window.ME);
