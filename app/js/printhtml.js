'use strict';
/* The print edition as a page that lays itself out in the browser that opens it, for any language and script: the
   browser shapes the text, breaks its lines and sets right-to-left scripts as it does any web page, in whatever fonts
   are named or given. The page then cuts the edition into pages itself, with the notes of each page at its foot,
   keyed to markers in the text, and the browser's Print, or Save as PDF, makes the PDF: with the fonts embedded and
   the text searchable, in any script. */
(function (ME) {
  const { U } = ME;
  const P = {};

  P.PAPER = { a4: { name: 'A4', w: '210mm', h: '297mm' }, letter: { name: 'US Letter', w: '8.5in', h: '11in' }, book: { name: 'Book, 156 × 234 mm', w: '156mm', h: '234mm' } };
  // lines: numbered afresh on each page, or through the whole text; every: which lines carry their number
  P.DEFAULTS = { paper: 'a4', size: 12, font: '', fontId: null, lines: 'page', every: 5 };
  P.settings = (ed) => Object.assign({}, P.DEFAULTS, ed.print || {});

  const esc = (s) => U.escXml(String(s));
  // an apparatus entry as printed, with its <sup> kept and everything else as text
  const rich = (s) => esc(s).replace(/&lt;sup&gt;/g, '<sup>').replace(/&lt;\/sup&gt;/g, '</sup>').replace(/‡/g, '[…]');

  // a script as its name: sa-Deva or Deva is Devanagari; anything else as written
  const scriptName = (t) => {
    const m = /^(?:[a-z]{2,3}-)?([A-Z][a-z]{3})$/.exec(String(t || '').trim());
    if (!m) return t;
    try { return new Intl.DisplayNames(['en'], { type: 'script' }).of(m[1]) || t; } catch (e) { return t; }
  };
  // the language of the edited text, from its witnesses
  const langOf = (list) => { const l = list.map((x) => x.p && x.p.meta && x.p.meta.textLang).find(Boolean); return l || 'und'; };

  /* What the page needs: front matter, and each block's text with its anchors, and its notes by series. */
  /* opts.bare: for a book, only the text and its apparatus: no front matter, no running head, no versions */
  P.data = function (ed, list, built, opts) {
    const bare = !!(opts && opts.bare);
    const A = ME.Apparatus;
    const byMarkers = A.settings(ed).keys !== 'lines';
    const blocks = built.map((b) => {
      const markers = A.markers(ed, b);
      const { text, anchors, unsure, quotes } = A.anchors(b);
      // the text, with an anchor after each lemma, the uncertain words and the quotations marked
      const cuts = [];
      for (const an of anchors) if (markers.has(an.i)) cuts.push({ at: an.empty ? an.start : an.at, k: markers.get(an.i) });
      for (const [f, t] of unsure) { cuts.push({ at: f, open: true }); cuts.push({ at: t, close: true }); }
      for (const q of quotes || []) { cuts.push({ at: q.from, quote: q }); cuts.push({ at: q.to, close: true }); }
      cuts.sort((x, y) => x.at - y.at || (x.close ? -1 : 0) - (y.close ? -1 : 0));
      let html = '', pos = 0;
      for (const c of cuts) {
        html += esc(text.slice(pos, c.at));
        pos = c.at;
        if (c.open) html += '<span class="unsure">';
        else if (c.quote) html += '<span class="quote" title="' + esc(c.quote.work ? 'Quotation from ' + c.quote.work + (c.quote.n ? ' ' + c.quote.n : '') : 'Quotation') + '">';
        else if (c.close) html += '</span>';
        else html += '<span class="an" data-k="' + c.k + '">' + (byMarkers ? '<sup>' + c.k + '</sup>' : '') + '</span>';
      }
      html += esc(text.slice(pos));
      const tiers = A.tiers(ed, b.entries);
      const notes = [];
      b.entries.forEach((e, i) => {
        if (!markers.has(i)) return;
        const series = A.series(ed, b, e, tiers);
        const by = {};
        for (const s of series) {
          if (s === 'B') by.B = esc((e.lemma || '⌀') + ' ] ' + e.testimonia.map(ME.Layers.formatEvidence).join('; '));
          else if (s === 'E') { const d = e.decision; by.E = esc((e.lemma || '⌀') + ' ] ' + [d.type === 'selectio' ? 'chosen' : d.type, d.source, ...(d.reasons || []), d.note].filter(Boolean).join('; ')); }
          else by[s] = rich(A.format(ed, e));
        }
        notes.push({ k: markers.get(i), by });
      });
      // a layer of a layered edition: set in by its depth, with its [abbreviation] first
      const L = b.layer;
      const lead = L && L.abbr ? '<span class="labl" title="' + esc(L.name) + '">[' + esc(L.abbr) + ']</span> ' : '';
      return { id: b.table.unit, html: lead + html.replace(/\s+/g, ' ').trim(), notes, depth: L ? L.depth : 0, layer: L && L.depth ? L.code : '', abbr: L ? L.abbr || '' : '' };
    });
    const layered = blocks.some((b) => b.depth);
    const s = P.settings(ed);
    return {
      title: ed.title || 'Edition', editor: ed.editor || '', citation: ME.Publish.citation(ed), lang: langOf(list),
      // at the foot of every page: the edition's version and Manuscribe's
      bare, versions: bare ? '' : ME.Publish.versions(ed),
      conspectus: ME.Publish.conspectus(ed, list).map((r) => ({ siglum: r.siglum + (r.group ? ' (' + r.group + ')' : ''), desc: [[r.place, r.shelfmark || r.title].filter(Boolean).join(', '), r.date, scriptName(r.script), r.proofing].filter(Boolean).join('; ') })),
      principles: ME.Publish.declaration(ed, built), byMarkers, blocks,
      unspaced: ME.Norm.unspacedText(built.map((b) => b.text).join(' ').slice(0, 20000)),
      layers: layered ? ME.LayerIds.legend(ed) : [],
      stars: built.flatMap((b) => b.stars).map((x) => ({ id: x.id, wits: x.wits.join(' '), text: x.text })),
      // the indices chosen (opts.indices, as Concord.indices: all four when not given), set after the text
      indices: ME.Concord ? ME.Concord.indicesData(built, ME.Concord.wanted(opts)) : null,
      labels: { B: 'Testimonia:', C: 'Singular readings:', D: 'Spelling:', E: 'Decisions:' },
      paper: P.PAPER[s.paper] || P.PAPER.a4, size: s.size, lines: s.lines === 'text' ? 'text' : 'page', every: s.every === 1 ? 1 : 5,
    };
  };

  /* ---------- the layout, which runs in the page ---------- */

  // Runs inside the print page and may use nothing from outside it.
  async function paginate() {
    const D = JSON.parse(document.getElementById('edition-data').textContent);
    const book = document.getElementById('book');
    const el = (tag, cls, html) => { const x = document.createElement(tag); if (cls) x.className = cls; if (html !== undefined) x.innerHTML = html; return x; };
    /* The text is cut into pieces whose lines are measured. Words, where a language spaces them; letters, where it
       does not (Japanese, Chinese, Thai…), since a line may break inside a word there and a word would be counted
       on one line though it runs onto the next. */
    const unspaced = D.unspaced || /^(ja|zh|yue|th|lo|km|my|bo)\b/i.test(D.lang);
    const seg = (() => { try { return new Intl.Segmenter(D.lang === 'und' ? undefined : D.lang, { granularity: unspaced ? 'grapheme' : 'word' }); } catch (e) { return null; } })();
    /* The scripts of India and their neighbours have no words a dictionary could hyphenate, and a compound can be longer
       than the line. A word of them may break between its akṣaras, marked by a soft hyphen, which shows only where the
       line does break: never within a cluster (after a virama), and at least two akṣaras on each side. */
    const SHY = '\u00AD';
    const INDIC = /[\u0900-\u0DFF\u{11000}-\u{11DFF}]/u;
    const VIRAMA = /[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u0DCA\u{11046}\u{1107F}\u{110B9}\u{11133}\u{11134}\u{111C0}\u{11235}\u{112EA}\u{1134D}\u{11442}\u{114C2}\u{115BF}\u{1163F}\u{116B6}\u{1172B}\u{11839}\u{11C3F}\u{11D45}\u200C\u200D]/u;
    const inAksharas = (word) => {
      if (!INDIC.test(word)) return [word];
      const chars = Array.from(word), starts = [0];
      for (let i = 1; i < chars.length; i++) {
        // a new akṣara begins at a letter, unless the sign before it joins the two; the avagraha belongs to what it follows
        if (/\p{L}/u.test(chars[i]) && chars[i] !== '\u093D' && !VIRAMA.test(chars[i - 1])) starts.push(i);
      }
      if (starts.length < 4) return [word];
      const out = [];
      let from = 0;
      for (let k = 2; k <= starts.length - 2; k++) { out.push(chars.slice(from, starts[k]).join('') + SHY); from = starts[k]; }
      out.push(chars.slice(from).join(''));
      return out;
    };
    let pageNo = 0;
    const report = { pages: 0, overfull: 0, pagesInfo: [] };
    let pg = null, textLines = 0;
    /* A page that is finished is checked (its markers and notes, its text clear of its notes), and then taken out of
       the layout until the end: the browser lays out only the page being filled, however long the edition, and has
       nothing to lay out again when it is short of memory and drops what it had measured. */
    function shut(page) {
      const p = page.el;
      const inText = [...p.querySelectorAll('.body .an')].map((x) => x.closest('[data-block]').dataset.block + '#' + x.dataset.k);
      const inFoot = [...new Set([...p.querySelectorAll('.foot .note')].map((x) => x.dataset.k))];
      const body = page.body.getBoundingClientRect(), fr = page.foot.getBoundingClientRect(), pr = p.getBoundingClientRect();
      report.pagesInfo.push({ inText, inFoot, clear: !page.foot.childElementCount || body.bottom <= fr.top + 0.5, within: fr.bottom <= pr.bottom + 0.5 });
      if (page.onShut) page.onShut();
      p.classList.add('off');
    }
    function newPage(running) {
      // the lines of the page before go into the count through the text
      if (pg && pg.lines) textLines += pg.lines;
      if (pg) shut(pg);
      const p = el('section', 'page');
      pageNo++;
      p.id = 'page-' + pageNo;
      const head = running && !D.bare;
      p.innerHTML = (head ? '<header class="rh"><span class="rt"></span><span class="pn">' + pageNo + '</span></header>' : '') + '<div class="body"></div><div class="foot"></div>' + (D.versions ? '<div class="versions"></div>' : '');
      if (head) p.querySelector('.rt').textContent = D.title;
      if (D.versions) p.querySelector('.versions').textContent = D.versions;
      book.appendChild(p);
      return { el: p, body: p.querySelector('.body'), foot: p.querySelector('.foot'), notes: [], running, no: pageNo };
    }
    // does the page's body still clear its notes, and the page's bottom?
    const fits = (pg) => {
      const page = pg.el.getBoundingClientRect(), body = pg.body.getBoundingClientRect();
      const limit = pg.foot.childElementCount ? pg.foot.getBoundingClientRect().top - 8 : page.bottom - parseFloat(getComputedStyle(pg.el).paddingBottom);
      return body.bottom <= limit + 0.5;
    };
    const SER = ['A', 'B', 'C', 'D', 'E'];
    let textDir = '';
    // in a layered edition, the notes keep the order of the blocks: a verse's, then its commentary's under its [abbreviation]
    const abbrOf = new Map(D.layers.map((l) => [l.code, l.abbr]));
    function drawNotes(pg, trial) { // on a trial only the height of the notes matters
      pg.foot.innerHTML = '';
      // the notes run in the direction of the text, right to left for Arabic or Hebrew
      if (textDir) pg.foot.dir = textDir;
      for (const s of SER) {
        const here = pg.notes.filter((n) => n.note.by[s]);
        if (!here.length) continue;
        const p = el('p', 'ser ser-' + s);
        if (D.labels[s]) p.appendChild(el('span', 'lab', D.labels[s]));
        for (const n of here) {
          const span = el('span', 'note');
          span.dataset.k = n.block + '#' + n.note.k;
          // the note's number on this page (or its line), a link back to its place in the text
          const i = pg.notes.indexOf(n) + 1;
          span.innerHTML = '<a class="nk" id="fn-' + pg.no + '-' + i + '" href="#fr-' + pg.no + '-' + i + '">' + (D.byMarkers ? i : n.line) + '</a> ' + n.note.by[s];
          p.appendChild(span);
          p.appendChild(document.createTextNode(' '));
        }
        pg.foot.appendChild(p);
      }
      // the markers in the text take the same numbers, 1 on, on each page, and lead to their notes
      if (!trial) pg.notes.forEach((n, j) => {
        const an = [...pg.body.querySelectorAll('[data-block] .an[data-k="' + n.note.k + '"]')].find((x) => x.closest('[data-block]').dataset.block === n.block);
        if (!an) return;
        an.id = 'fr-' + pg.no + '-' + (j + 1);
        const sup = an.querySelector('sup');
        if (sup) sup.innerHTML = '<a href="#fn-' + pg.no + '-' + (j + 1) + '">' + (j + 1) + '</a>';
      });
    }
    // ---- front matter (not for a book) ----
    if (!D.bare) {
    pg = newPage(false);
    const front = (node) => { pg.body.appendChild(node); if (!fits(pg) && pg.body.childElementCount > 1) { pg.body.removeChild(node); pg = newPage(false); pg.body.appendChild(node); } };
    { const x = el('h1', 'title'); x.textContent = D.title; front(x); }
    if (D.editor) { const x = el('p', 'editor'); x.textContent = 'edited by ' + D.editor; front(x); }
    { const x = el('p', 'cite'); x.textContent = D.citation; front(x); }
    front(el('h2', null, 'Conspectus siglorum'));
    { const t = el('table', 'consp'); for (const r of D.conspectus) { const tr = el('tr'); const a = el('td', 'sig'); a.textContent = r.siglum; const b = el('td'); b.textContent = r.desc; tr.append(a, b); t.appendChild(tr); } front(t); }
    if (D.layers.some((l) => l.abbr)) {
      front(el('h2', null, D.layers.some((l) => !l.depth && l.abbr) ? 'The text and its commentaries' : 'The commentaries'));
      const t = el('table', 'consp');
      for (const l of D.layers.filter((x) => x.abbr)) { const tr = el('tr'); const a = el('td', 'sig'); a.textContent = '[' + l.abbr + ']'; const b = el('td'); b.textContent = l.name; b.style.paddingInlineStart = (Math.max(0, l.depth - 1) * 1.2) + 'em'; tr.append(a, b); t.appendChild(tr); }
      front(t);
    }
    front(el('h2', null, 'Editorial principles'));
    for (const text of D.principles) { const x = el('p', 'pr'); x.textContent = text; front(x); }
    }
    // ---- the edition ----
    pg = newPage(true);
    // a long edition: the page says how far it has got, and lets others draw. Its work is the blocks, then the
    // indices a dozen entries at a time; rest(done) says how many of those units are done
    const channel = new MessageChannel();
    const IX = D.indices || {};
    const ixItems = (IX.padas || []).length + (IX.words || []).length + (IX.quotes || []).length + (IX.byWork || []).reduce((a, [, qs]) => a + 1 + qs.length, 0);
    const units = D.blocks.length + Math.ceil(ixItems / 12);
    let slice = performance.now(), blockNo = -1; // the block being laid out, from 0
    const rest = async (done) => {
      if (performance.now() - slice <= 40) return;
      window.__paginating = Math.min(1, done / units);
      await new Promise((resolve) => { channel.port1.onmessage = resolve; channel.port2.postMessage(0); });
      slice = performance.now();
    };
    for (const b of D.blocks) {
      blockNo++;
      await rest(blockNo);
      /* The whole block, to find its lines: set on the page itself, where it will stand if it fits whole, as most
         blocks do. It is then laid out once, not once to be measured and again in its place. */
      const depthCls = b.depth ? ' d' + Math.min(b.depth, 6) : '';
      const full = el('p', 'txt' + depthCls + ' first');
      full.lang = D.lang; full.dir = 'auto';
      full.dataset.from = 0; full.dataset.block = b.id;
      full.innerHTML = b.html;
      // measured with the numbers its markers will have on this page, so that renumbering them cannot make a line
      // longer (on the next page they start again from 1, and are no wider)
      if (D.byMarkers) { let k = pg.notes.length; for (const sup of full.querySelectorAll('.an sup')) sup.textContent = String(++k); }
      pg.body.appendChild(full);
      if (!textDir) textDir = getComputedStyle(full).direction;
      // cut its text into words, each in a span, so that each knows its line
      const items = [];
      const walk = (node, into) => {
        for (const c of Array.from(node.childNodes)) {
          if (c.nodeType === 3) {
            const parts = seg ? Array.from(seg.segment(c.nodeValue), (x) => x.segment) : c.nodeValue.split(/(\s+)/);
            const frag = document.createDocumentFragment();
            for (const t of parts) { if (!t) continue; for (const piece of inAksharas(t)) { const s = el('span', 'w'); s.textContent = piece; frag.appendChild(s); into.push({ node: s }); } }
            c.replaceWith(frag);
          } else if (c.classList && c.classList.contains('an')) into.push({ node: c, anchor: +c.dataset.k });
          else if (c.classList && c.classList.contains('unsure')) { const inner = []; walk(c, inner); for (const x of inner) x.unsure = true; into.push(...inner); }
          else into.push({ node: c });
        }
      };
      // with dir="auto" the browser looks through the whole paragraph again at each word put in: minutes over a long block
      full.removeAttribute('dir');
      walk(full, items);
      full.dir = 'auto';
      // a new line where a piece starts below the bottom of the line so far: pieces set in different fonts (kanji
      // and kana, say) sit a little higher or lower on one line, and are not a line each
      let line = -1, bottom = -Infinity;
      for (const it of items) {
        const r = it.node.getClientRects()[0] || it.node.getBoundingClientRect();
        if (it.node.textContent.trim() || it.anchor) {
          if (r.top >= bottom - 1) { line++; bottom = r.bottom; } else bottom = Math.max(bottom, r.bottom);
        }
        it.line = Math.max(0, line);
      }
      const nLines = line + 1;
      const lineH = parseFloat(getComputedStyle(full).lineHeight) || 0;
      const notesByK = new Map(b.notes.map((n) => [n.k, n]));
      const noteOf = (k) => notesByK.get(k);
      // where each line's pieces begin: a long block is not searched for each fragment of it
      const firstOf = [];
      items.forEach((it, i) => { if (firstOf[it.line] === undefined) firstOf[it.line] = i; });
      // the index just after line z
      const endOf = (z) => (z + 1 < nLines && firstOf[z + 1] !== undefined ? firstOf[z + 1] : items.length);
      const lineOfAnchor = new Map(items.filter((x) => x.anchor).map((x) => [x.anchor, x.line + 1]));
      // a fragment of the block: the pieces from..to - 1, as a paragraph of its own
      const fragment = (from, to) => {
        const p = el('p', 'txt' + depthCls + (to < items.length ? ' cont' : '') + (from === 0 ? ' first' : ''));
        p.lang = D.lang;
        let un = null;
        for (let i = from; i < to; i++) {
          const it = items[i];
          const node = it.node.cloneNode(true);
          if (it.unsure) { if (!un) { un = el('span', 'unsure'); p.appendChild(un); } un.appendChild(node); } else { un = null; p.appendChild(node); }
        }
        // a word carried over to the next page has no line break here for the soft hyphen to show at
        if (to < items.length) { const ws = p.querySelectorAll('.w'), end = ws[ws.length - 1]; if (end && end.textContent.endsWith(SHY)) end.textContent = end.textContent.slice(0, -1) + '-'; }
        p.dir = 'auto'; // last, for the same reason
        p.dataset.from = from; p.dataset.block = b.id;
        return p;
      };
      // a note cites its line as numbered in the margin: on the page, or through the text
      const notesIn = (from, to) => items.slice(from, to).filter((x) => x.anchor).map((x) => ({ block: b.id, layer: b.layer, note: noteOf(x.anchor), line: lineBase(pg) + (x.line - items[from].line) + 1 })).filter((n) => n.note);
      // place it: on each page, as many lines as fit with their notes. No internal reference is printed: a reader
      // finds a place by the page, its lines and the notes' numbers
      let at = 0;
      while (at < items.length) {
        await rest(blockNo + at / items.length);
        const a = items[at].line;
        const headEl = null;
        // at the start of the block, what is shown is the block itself (put back, if it was sent on to a new page)
        if (at === 0 && !full.isConnected) pg.body.appendChild(full);
        let best = -1, shown = at === 0 ? full : null;
        const tryUpTo = (to) => {
          const p = fragment(at, to);
          if (shown) shown.replaceWith(p); else pg.body.appendChild(p);
          shown = p;
          const kept = pg.notes;
          pg.notes = kept.concat(notesIn(at, to));
          drawNotes(pg, true);
          const ok = fits(pg);
          pg.notes = kept;
          return ok;
        };
        /* The most lines that fit. The first guess is what the room left on the page holds, at the height of a line:
           it is right, or a line out, nearly always. Then by leaps, doubling, and halving the gap between what fits
           and what does not. */
        let whole = false;
        if (at === 0) {
          // does the block fit as it stands, with its notes?
          const kept = pg.notes;
          pg.notes = kept.concat(notesIn(0, items.length));
          drawNotes(pg, true);
          whole = fits(pg);
          pg.notes = kept;
          if (whole) best = nLines - 1;
        }
        if (!whole) {
          // (a block that did not fit whole: its last line is known not to)
          let lo = a - 1, hi = at === 0 ? nLines - 1 : nLines;
          if (lineH && lo + 1 < hi) {
            const page = pg.el.getBoundingClientRect(), from = shown ? shown.getBoundingClientRect().top : pg.body.getBoundingClientRect().bottom;
            const limit = pg.foot.childElementCount ? pg.foot.getBoundingClientRect().top - 8 : page.bottom - parseFloat(getComputedStyle(pg.el).paddingBottom);
            const guess = Math.max(a, Math.min(hi - 1, a - 1 + Math.floor((limit - from) / lineH)));
            if (tryUpTo(endOf(guess))) lo = best = guess; else hi = guess;
          }
          for (let leap = 1; lo + 1 < hi;) {
            const z = hi === nLines ? Math.min(lo + leap, nLines - 1) : (lo + hi) >> 1;
            if (tryUpTo(endOf(z))) { lo = best = z; leap *= 2; } else hi = z;
          }
        }
        if (best < 0) {
          shown.remove();
          if (headEl) headEl.remove();
          drawNotes(pg);
          if (pg.body.childElementCount) { pg = newPage(true); continue; }
          // not one line fits even on an empty page: it is set anyway, and counted
          if (headEl) pg.body.appendChild(headEl);
          const to = endOf(a), p = fragment(at, to);
          pg.body.appendChild(p);
          pg.notes = pg.notes.concat(notesIn(at, to));
          drawNotes(pg);
          report.overfull++;
          numberLines(pg, p);
          at = to;
          if (at < items.length) pg = newPage(true);
          continue;
        }
        let to = endOf(best);
        /* Set in place the text can take up a little less room than it was measured to, and the last line then comes out
           short and is stretched across the page. So as many pieces of the next line as still leave it the same height. */
        if (!whole && to < items.length) {
          tryUpTo(to);
          const height = shown.getBoundingClientRect().height;
          for (let lo = to, hi = endOf(best + 1); lo + 1 < hi;) {
            const mid = (lo + hi) >> 1;
            if (tryUpTo(mid) && shown.getBoundingClientRect().height <= height + 0.5) { lo = to = mid; } else hi = mid;
          }
        }
        const p = whole ? full : fragment(at, to);
        if (!whole) shown.replaceWith(p);
        pg.notes = pg.notes.concat(notesIn(at, to));
        drawNotes(pg);
        numberLines(pg, p);
        at = to;
        if (at < items.length) pg = newPage(true);
      }
    }
    // the lines of the text, counted down the page, or on through the text; every fifth (or every one) numbered
    function lineBase(page) { return (D.lines === 'text' ? textLines : 0) + (page.lines || 0); }
    function numberLines(page, p) {
      const tops = [];
      let bottom = -Infinity;
      const rects = [...p.querySelectorAll('.w')].filter((s) => s.textContent.trim()).map((s) => s.getClientRects()[0]).filter(Boolean).sort((x, y) => x.top - y.top);
      for (const r of rects) { if (r.top >= bottom - 1) { tops.push(r.top); bottom = r.bottom; } else bottom = Math.max(bottom, r.bottom); }
      const base = page.el.getBoundingClientRect();
      const rtl = getComputedStyle(p).direction === 'rtl';
      const from = lineBase(page);
      page.lines = (page.lines || 0) + tops.length;
      tops.forEach((t, i) => {
        const n = from + i + 1;
        if (n % D.every) return;
        const m = el('span', 'ln' + (rtl ? ' rtl' : ''));
        m.textContent = n;
        m.style.top = (t - base.top) + 'px';
        page.el.appendChild(m);
      });
    }
    // ---- additional passages ----
    if (D.stars.length) {
      pg = newPage(true);
      pg.body.appendChild(el('h2', null, 'Additional passages'));
      for (const s of D.stars) { const x = el('p', 'star'); x.lang = D.lang; x.dir = 'auto'; x.textContent = s.id + ' (' + s.wits + '): ' + s.text; pg.body.appendChild(x); if (!fits(pg)) { pg.body.removeChild(x); pg = newPage(true); pg.body.appendChild(x); } }
    }
    // ---- the indices, at the back: each from a new page, in columns, as many entries to a page as fit ----
    // (an entry is kept whole in its column; a long one, a word with hundreds of references, may break, else it
    // would fit nowhere and have a page to itself, cut off)
    const item = (text, ref, cls) => { const li = el('li', [cls, text.length + (ref || '').length > 300 ? 'long' : ''].filter(Boolean).join(' ')); li.lang = D.lang; li.dir = 'auto'; li.textContent = text; if (ref) { const r = el('span', 'ref'); r.textContent = ' ' + ref; li.appendChild(r); } return li; };
    let batches = 0;
    /* An index is long, and a list in columns is laid out whole, several times over, whenever it is measured: so it
       is measured as little as may be. Every entry's height is taken once, in a single column as wide as a column of
       the list, a great many entries to one layout. Each page then takes the entries whose heights add up to its
       columns, and the browser checks that: the list is given the height of the room on the page and filled column
       after column, which is one pass of layout, and an entry that does not fit shows in a column beyond the last.
       When a page is done its list is left to balance its columns, as it is printed. */
    const flow = async (items, wide) => {
      if (!items.length) return;
      const cls = 'idx' + (wide ? ' wide' : '');
      const newList = () => { const x = el('ul', cls); pg.body.appendChild(x); return x; };
      let ul = newList();
      const cs = getComputedStyle(ul);
      const ncol = parseInt(cs.columnCount, 10) || (wide ? 2 : 3), gap = parseFloat(cs.columnGap) || 0;
      const colW = (ul.getBoundingClientRect().width - gap * (ncol - 1)) / ncol;
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.45;
      // 1. the height of each entry
      const probe = el('ul', cls);
      probe.style.cssText = 'columns:auto;position:absolute;visibility:hidden;left:0;top:0;width:' + colW + 'px';
      pg.el.appendChild(probe);
      const h = new Float64Array(items.length + 1);
      for (let s = 0; s < items.length; s += 1500) {
        await rest(D.blocks.length + batches);
        const part = items.slice(s, s + 1500);
        for (const li of part) probe.appendChild(li);
        part.forEach((li, k) => { h[s + k] = li.getBoundingClientRect().height + (li.classList.contains('idx-work') ? parseFloat(getComputedStyle(li).marginTop) || 0 : 0); });
        probe.textContent = '';
      }
      probe.remove();
      // 2. page by page
      const limitOf = (page) => (page.foot.childElementCount ? page.foot.getBoundingClientRect().top - 8 : page.el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(page.el).paddingBottom));
      // has the last entry run past the foot of the last column?
      const over = () => {
        const last = ul.lastElementChild;
        if (!last) return false;
        const u = ul.getBoundingClientRect(), rs = last.getClientRects(), r = rs[rs.length - 1];
        return !r || r.right > u.right + 0.5 || r.left < u.left - 0.5 || r.bottom > u.bottom + 0.5;
      };
      for (let i = 0; i < items.length;) {
        await rest(D.blocks.length + batches);
        const room = limitOf(pg) - ul.getBoundingClientRect().top;
        // the entries that fill the columns, by their heights; a long entry, or one taller than a column, breaks at a line
        let col = 0, used = 0, j = i, left = h[i];
        while (j < items.length && col < ncol) {
          if (used + left <= room + 0.5) { used += left; j++; left = h[j]; continue; }
          if (items[j].classList.contains('long') || used === 0) left -= Math.max(0, Math.floor((room - used + 0.5) / lh)) * lh;
          col++; used = 0;
        }
        let n = j - i;
        ul.style.height = Math.max(0, room) + 'px'; ul.style.columnFill = 'auto';
        for (let k = 0; k < n; k++) ul.appendChild(items[i + k]);
        // the browser has the last word: fewer if they run over, more while they fit
        while (n && over()) { ul.removeChild(ul.lastElementChild); n--; }
        if (n === j - i) while (i + n < items.length) { ul.appendChild(items[i + n]); if (over()) { ul.removeChild(ul.lastElementChild); break; } n++; }
        // one entry that fits nowhere is set anyway
        if (!n && pg.body.childElementCount === 1) { ul.appendChild(items[i]); n = 1; report.overfull++; }
        batches += Math.ceil(n / 12) || 1;
        i += n;
        if (!n) pg.body.removeChild(ul);
        else { const list = ul; pg.onShut = () => { list.style.height = ''; list.style.columnFill = ''; }; }
        if (i < items.length) { pg = newPage(true); ul = newList(); }
      }
    };
    const section = async (title, items, wide) => { if (!items.length) return; pg = newPage(true); pg.body.appendChild(el('h2', null, title)); await flow(items, wide); };
    await section('Index of pādas', (IX.padas || []).map(([p, r]) => item(p, r)));
    await section('Index of words', (IX.words || []).map(([w, r]) => item(w, r.join(', '))));
    await section('Index of quotations', (IX.quotes || []).map(([t, r, w, n]) => item(t, r + (w ? ' (' + w + (n ? ' ' + n : '') + ')' : ''))), true);
    await section('Quotations by work', (IX.byWork || []).flatMap(([w, qs]) => [item(w || 'Work not named', '', 'idx-work')].concat(qs.map(([t, r, n]) => item(t, r + (n ? ' ' + n : ''))))), true);
    // the last page is checked as each one before it was; then all are shown again, to read and to print, unless
    // they are to be taken one at a time (D.hold: the PDF captured from the page, Capture.pdf)
    shut(pg);
    if (!D.hold) for (const p of document.querySelectorAll('.page.off')) p.classList.remove('off');
    report.pages = pageNo;
    window.__paginated = report;
    if (D.autoPrint) setTimeout(() => window.print(), 300);
  }

  const CSS = (d) => `
@page { size: ${d.paper.w} ${d.paper.h}; margin: 0; }
:root { --pw: ${d.paper.w}; --ph: ${d.paper.h}; --size: ${d.size}pt; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #e9e5dc; }
body { font-family: var(--font); color: #1d1a16; }
#book { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 14px 0; }
.page { position: relative; width: var(--pw); height: var(--ph); background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,.18); padding: 20mm 18mm 18mm 20mm; overflow: hidden; break-after: page; page-break-after: always; }
.rh { position: absolute; top: 10mm; left: 20mm; right: 18mm; display: flex; justify-content: space-between; font-size: calc(var(--size) * 0.72); border-bottom: 0.4pt solid #555; padding-bottom: 1.5mm; }
.body { font-size: var(--size); line-height: 1.55; }
/* the edition's version and Manuscribe's, under the notes of every page */
.versions { position: absolute; left: 20mm; right: 18mm; bottom: 8mm; text-align: center; font-size: calc(var(--size) * 0.6); color: #8a7c66; }
.page.off { display: none; }
.txt { margin: 0 0 0.4em; text-align: justify; hyphens: auto; overflow-wrap: break-word; }
.txt.cont { text-align-last: justify; }
.bid { font-size: calc(var(--size) * 0.72); color: #6b5a3e; margin-top: 0.7em; }
/* the layers of a layered edition: each deeper one set in further, and smaller */
.d1 { margin-inline-start: calc(var(--size) * 1.4); } .d2 { margin-inline-start: calc(var(--size) * 2.8); } .d3 { margin-inline-start: calc(var(--size) * 4.2); }
.d4 { margin-inline-start: calc(var(--size) * 5.4); } .d5 { margin-inline-start: calc(var(--size) * 6.4); } .d6 { margin-inline-start: calc(var(--size) * 7.2); }
.txt.d1 { font-size: 0.93em; } .txt.d2 { font-size: 0.87em; } .txt.d3 { font-size: 0.82em; } .txt.d4, .txt.d5, .txt.d6 { font-size: 0.78em; }
.labl { font-weight: 600; color: #8c2a17; }
.quote { color: #1f4e8c; }
.ser-layer .labl { margin-inline-end: 0.4em; }
.an sup, .nk { color: #8c2a17; }
.an sup a { color: inherit; text-decoration: none; }
a.nk { color: #8c2a17; text-decoration: none; }
.txt.first { margin-top: 0.45em; }
.an sup { font-size: 0.6em; line-height: 0; }
.unsure { text-decoration: underline dotted; text-underline-offset: 0.25em; }
.ln { position: absolute; left: 9mm; font-size: calc(var(--size) * 0.66); color: #6b5a3e; line-height: 1.6; }
.ln.rtl { left: auto; right: 8mm; }
.foot { position: absolute; left: 20mm; right: 18mm; bottom: 18mm; font-size: calc(var(--size) * 0.72); line-height: 1.38; border-top: 0.4pt solid #555; padding-top: 2mm; }
.foot:empty { display: none; }
.ser { margin: 0 0 1mm; text-align: justify; }
.lab { font-style: italic; margin-inline-end: 0.4em; }
.note { margin-inline-end: 1.1em; unicode-bidi: isolate; }
.nk { font-weight: 700; }
.bid, .foot .bid { font-weight: 600; }
h1.title { font-size: calc(var(--size) * 2); font-weight: 600; text-align: center; margin: 45mm 0 4mm; }
.editor { text-align: center; font-size: calc(var(--size) * 1.05); margin: 0 0 6mm; }
.cite { text-align: center; font-size: calc(var(--size) * 0.75); margin: 0 0 14mm; }
h2 { font-size: calc(var(--size) * 1.1); font-weight: 600; margin: 6mm 0 2mm; }
.consp { border-collapse: collapse; font-size: calc(var(--size) * 0.85); }
.consp td { padding: 0.5mm 4mm 0.5mm 0; vertical-align: top; }
.consp .sig { font-weight: 600; white-space: nowrap; }
.pr { font-size: calc(var(--size) * 0.85); text-align: justify; margin: 0 0 2mm; }
/* the indices: in columns, a long entry hanging, its references muted */
.idx { columns: 3; column-gap: 5mm; list-style: none; margin: 0; padding: 0; font-size: calc(var(--size) * 0.8); line-height: 1.45; }
.idx.wide { columns: 2; }
.idx li { break-inside: avoid; padding-inline-start: 1.2em; text-indent: -1.2em; }
.idx li.long { break-inside: auto; }
.idx .ref { color: #6b5a3e; font-size: 0.9em; }
.idx .idx-work { font-weight: 600; margin-top: 0.6em; padding-inline-start: 0; text-indent: 0; break-after: avoid; }
@media print { html, body { background: #fff; } #book { display: block; padding: 0; } .page { box-shadow: none; margin: 0; } }
`;

  /* The whole page, as a string: open it in a browser, or print it. fonts: [{name, data: base64, format}] */
  P.html = function (ed, list, built, opts) {
    const d = P.data(ed, list, built, opts);
    d.autoPrint = !!(opts && opts.autoPrint);
    d.hold = !!(opts && opts.hold);
    const s = P.settings(ed);
    const faces = ((opts && opts.fonts) || []).map((f) => "@font-face { font-family: '" + f.name.replace(/'/g, '') + "'; src: url(data:font/" + (f.format || 'ttf') + ';base64,' + f.data + "); }").join('\n');
    // the edition's font file, then the fonts the editor names, then Manuscribe's own, then the browser's
    const q = (f) => "'" + f.name.replace(/'/g, '') + "'";
    const given = (opts && opts.fonts) || [];
    const stack = [].concat(given.filter((f) => f.kind === 'edition' || (!f.kind && f.name !== 'Tiro Devanagari Sanskrit')).map(q), s.font ? [s.font] : [], given.filter((f) => f.name === 'Tiro Devanagari Sanskrit').map(q), given.filter((f) => f.kind === 'noto').map(q), ["'Noto Serif'", "'Times New Roman'", 'serif']).join(', ');
    const json = JSON.stringify(d).replace(/</g, '\\u003c');
    return '<!doctype html>\n<html lang="' + esc(d.lang) + '">\n<head>\n<meta charset="utf-8">\n<title>' + esc(d.title) + '</title>\n<meta name="generator" content="Manuscribe ' + esc(ME.VERSION) + '">\n'
      + '<style>' + faces + '\n:root { --font: ' + stack + '; }' + CSS(d) + '</style>\n</head>\n<body>\n<div id="book"></div>\n'
      + '<script type="application/json" id="edition-data">' + json + '</script>\n'
      + '<script>(function () { const go = () => (' + paginate.toString().replace(/<\/script/gi, '<\\/script') + ')(); if (document.fonts && document.fonts.ready) Promise.all([...document.fonts].map((f) => f.load().catch(() => null))).then(() => document.fonts.ready).then(go, go); else window.addEventListener("load", go); })();</' + 'script>\n</body>\n</html>\n';
  };

  /* The fonts to embed: the editor's own, if given, and the Devanagari font of Manuscribe where the text needs it. */
  /* The fonts the page carries, in the order it tries them: the edition's own font file; Manuscribe's Tiro, for
     Devanagari and Latin; and for every other letter of the edition, the Noto font of its script (FontLib), fetched
     once and kept in this browser, with only the glyphs the edition uses. list: the witnesses, whose languages choose
     between the Chinese, Japanese and Korean fonts. -> [{name, data (base64), format, kind}] */
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); };
  P.textOf = (ed, built) => [ed.title || '', ed.editor || '', ME.Publish.citation(ed), ...ME.Publish.declaration(ed, built), ...built.map((b) => b.text), ...Object.values(ME.Concord ? ME.Concord.TITLES : {}), 'Work not named',
    ...built.flatMap((b) => b.entries.map((e) => ME.Apparatus.format(ed, e))), ...ME.LayerIds.legend(ed).map((l) => l.abbr + ' ' + l.name)].join('\n');
  P.fonts = async function (ed, built, list) {
    const out = [];
    const s = P.settings(ed);
    if (s.fontId && ME.Store.getFont) { const f = await ME.Store.getFont(s.fontId); if (f) out.push({ name: 'Edition ' + f.name, data: f.data, format: f.format, kind: 'edition' }); }
    const text = P.textOf(ed, built);
    // Manuscribe's own font where the edition has Devanagari: the page and the PDF then set its Latin in it too
    const t = ME.FontLib && ME.FontLib.needsTiro(text) ? await ME.Publish.font() : null;
    if (t) out.push({ name: 'Tiro Devanagari Sanskrit', data: t.base64, format: 'ttf', kind: 'tiro' });
    if (!ME.FontLib || !ME.Shaper || typeof WebAssembly === 'undefined') return out;
    try {
      await ME.Shaper.load();
      if (t && !P.tiro) P.tiro = ME.Shaper.font(t.bytes);
      // the letters Tiro has not (all of them, without Tiro): the scripts whose fonts the page needs
      const lacking = [...new Set(Array.from(text))].filter((ch) => /\S/.test(ch) && !/[\u200B-\u200D\uFEFF]/.test(ch) && !(t && P.tiro.nominal(ch.codePointAt(0)))).join('');
      if (!lacking) return out;
      const langs = (list || []).map((x) => x.p && x.p.meta && x.p.meta.textLang).filter(Boolean);
      const got = await ME.FontLib.ensure(lacking, langs, (family) => { if (ME.U && ME.U.toast) ME.U.toast('Getting the font for ' + family.replace(/^Noto(Sans|Serif)?/, '').replace(/([a-z])([A-Z])/g, '$1 $2') + ' (Noto), once: it is kept in this browser', 'info', 4000); });
      for (const f of got.fonts) {
        const sh = ME.Shaper.font(f.bytes);
        const keep = ME.FontLib.glyphsOf(sh, text);
        out.push({ name: f.family, data: b64(ME.FontLib.subset(f.bytes, keep, 'web')), format: 'ttf', kind: 'noto', script: f.script });
      }
      P.missingFonts = got.missing;
    } catch (e) { /* the page then uses the browser's fonts */ }
    return out;
  };

  // Opens the edition, laid out, in a new window, and asks the browser to print it.
  // win: a tab opened already, in the click that asked for it (as Safari requires); else one is opened now
  P.open = async function (ed, list, built, win, opts) {
    // the indices ticked in Export, and the witnesses, whose languages choose a CJK font, as for the page saved
    const html = P.html(ed, list, built, { autoPrint: true, fonts: await P.fonts(ed, built, list), bare: !!(opts && opts.bare), indices: opts && opts.indices });
    const w = win && !win.closed ? win : window.open('', '_blank');
    if (!w) throw new Error('the browser blocked the new window: allow pop-ups for this page, or save the page and open it');
    w.document.open(); w.document.write(html); w.document.close();
    return w;
  };

  ME.PrintHTML = P;
})(window.ME);
