'use strict';
/* Export as one self-contained HTML page: the folios one below the other, looking as they do in
   the typing area. The look (ME.FOLIO_CSS), the measuring (ME.folioLayoutSource) and the font are
   copied into the page, so that it needs no other file. */
(function (ME) {
  const { U, Model, Editor, Export } = ME;

  // Manuscribe's font, kept in this browser once fetched
  const loadFont = () => ME.Publish.font();

  const EDITING_ATTRS = ['contenteditable', 'spellcheck', 'autocapitalize', 'autocorrect', 'data-a', 'data-c', 'data-t', 'data-num', 'data-i'];

  function folioMarkup(project, entry, pageSize) {
    const g = Editor.typingGeom(project, entry, pageSize);
    const rules = Editor.ruleXs(g);
    const folio = Editor.buildFolio(project, entry, g);
    U.$$('.box-tag', folio).forEach((x) => x.remove());
    const sides = Editor.collectNotes(folio);
    let k = 0;
    for (const [side, items] of Object.entries(sides)) {
      const host = folio.querySelector('.margin-' + side);
      for (const it of items) {
        const el = Editor.marginNote(it);
        it.chip.dataset.m = el.dataset.m = String(++k);
        host.appendChild(el);
      }
    }
    folio.querySelector('.margin-foot').hidden = !sides.foot.length;
    for (const n of [folio, ...folio.querySelectorAll('*')]) for (const a of EDITING_ATTRS) n.removeAttribute(a);
    folio.dataset.g = JSON.stringify({ type: g.type, aspect: g.aspect, lines: g.lines, boxes: g.boxes, rules: { left: rules.left, right: rules.right }, scale: project.settings.textScale || 1 });
    return folio.outerHTML;
  }

  const VIEW_CSS = `
.made { text-align: center; font: 12px system-ui, sans-serif; color: #8a7c66; padding: 18px 0 28px; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { background: var(--bg); }
body { margin: 0; color: var(--ink); font: 14px/1.45 var(--ui); }
.view-bar {
  position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px; padding: 8px 24px;
  background: var(--chrome); color: var(--chrome-ink);
}
.view-title { font-weight: 650; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.view-bar select { margin-left: auto; flex: none; font: 600 13px var(--ui); padding: 3px 6px; border-radius: 7px; }
main { padding: 20px 24px 60vh; overflow-x: auto; } /* the last folio can come up to the top too */
/* a folio far off the screen is not drawn until it comes near (a long page opens at once) */
.leaf { padding-bottom: 34px; scroll-margin-top: 54px; content-visibility: auto; contain-intrinsic-size: auto 900px; }
.leaf h2 { margin: 0 auto 8px; font: 650 13px var(--ui); color: var(--muted); }
.leaf h2 .proof { margin-left: 8px; padding: 1px 7px; border-radius: 9px; font-size: 11px; font-weight: 600; background: #e3ecdc; color: #2e5a2a; }
.leaf h2 .proof.src { background: #eee5d6; color: #6b5a3e; }
.legend { margin: 0 auto 14px; font: 12px var(--ui); color: var(--muted); }
.folio .line, .folio .chip, .mnote sup { cursor: inherit; }
.line:hover, .line.mline:hover, .margin-foot .mline:hover { background: none; }
.box:hover { outline: none; }
.t-subst:hover, .t-choice:hover { background: none; }
`;

  // runs in the exported page
  /* The page's own script. It comes before the folios, and each folio is sized as soon as the browser has read it
     (__leaf, called by a line of script after each), so that a long page shows its first folios while the rest is
     still coming; the lines of a folio are measured only as it comes near the screen. __ready, after the last, wires
     the folio list, a new size of the window and the font's arrival. */
  function viewer() {
    const F = ME.FolioLayout;
    const folios = [];
    const geom = (f) => f._g || (f._g = JSON.parse(f.dataset.g));
    function finish(f) {
      if (f._done) return;
      f._done = true;
      for (const line of f.querySelectorAll('.line:not(.mline)')) { line.style.removeProperty('--fit'); F.fit(line); F.placeSignMarks(line); }
      for (const line of f.querySelectorAll('.mline')) F.placeSignMarks(line);
      const sides = {};
      for (const side of ['top', 'bottom', 'left', 'right']) {
        sides[side] = Array.from(f.querySelector('.margin-' + side).children).map((el) => ({ el, chip: f.querySelector('.chip[data-m="' + el.dataset.m + '"]') }));
      }
      F.margins(f, geom(f), geom(f).rules, sides);
    }
    // measuring every line of a long manuscript takes time: each folio is measured as it comes near
    const near = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) finish(e.target); }, { rootMargin: '150% 0px' });
    const width = () => Math.max(320, document.querySelector('main').clientWidth - 48);
    function size(f, w) {
      near.unobserve(f);
      f._done = false;
      F.size(f, geom(f), w, geom(f).scale);
      const foot = f.querySelector('.margin-foot');
      f.style.marginBottom = foot.hidden ? '' : foot.offsetHeight + 14 + 'px';
      const h = f.parentNode.querySelector('h2');
      h.style.width = w + 'px';
      near.observe(f);
    }
    function layout() { const w = width(); for (const f of folios) size(f, w); }
    window.__leaf = function (leaf) {
      const f = leaf && leaf.querySelector('.folio');
      if (!f) return;
      folios.push(f);
      size(f, width());
    };
    window.__ready = function () {
      let t = 0;
      window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(layout, 150); });
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(layout);
      // the folio list follows the reading
      const pick = document.getElementById('jump');
      pick.addEventListener('change', () => document.getElementById(pick.value).scrollIntoView());
      const here = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) pick.value = e.target.id; }, { rootMargin: '-50% 0px -50% 0px' });
      document.querySelectorAll('.leaf').forEach((x) => here.observe(x));
    };
  }

  // what is read as code in a <script> must not close it
  const inScript = (src) => src.replace(/<\/(script)/gi, '<\\/$1');

  // how far the folio side's text has got, beside its heading
  function proofBadges(project, label) {
    const w = ME.Model.levelWords(project, label);
    return w ? ' <span class="proof' + (w.ocr ? ' src' : '') + '" title="' + U.escAttr(w.long) + '">' + U.escHtml(w.badge) + '</span>' : '';
  }

  // opts: {folios: [labels] | null}. -> {html, folios, font}
  Export.html = async function (project, opts) {
    const o = opts || {};
    const pageSizes = (ME.App && ME.App.pageSizes) || {};
    const seen = new Set();
    const entries = Model.entries(project).filter((e) => {
      if (seen.has(e.label) || (o.folios && !o.folios.includes(e.label))) return false;
      seen.add(e.label);
      return project.pages[e.label] && Model.pageHasContent(project.pages[e.label]);
    });
    if (!entries.length) return { html: '', folios: 0, font: true };
    const m = project.meta;
    const title = (m.title || 'Untitled') + (m.siglum ? ' · ' + m.siglum : '');
    const leaves = entries.map((e, k) => '<section class="leaf" id="f' + k + '"><h2>Folio ' + U.escHtml(e.label) + proofBadges(project, e.label) + '</h2>' + folioMarkup(project, e, pageSizes[e.pdfPage] || (project.pdf && project.pdf.size)) + '</section>');
    const levels = ME.Model.proofLevels(project);
    const legend = entries.some((e) => ME.Model.proofOf(project, e.label)) && levels.length ? '<p class="legend">Proofreading levels: ' + levels.map((d, i) => (i + 1) + '. ' + U.escHtml(d)).join('; ') + '.</p>\n' : '';
    const options = entries.map((e, k) => '<option value="f' + k + '">' + U.escHtml(e.label) + '</option>').join('');
    // Tiro, only where the folios have Devanagari; other scripts are set in the reader's own fonts
    const needs = ME.FontLib.needsTiro(leaves.join(' '));
    const font = needs ? await loadFont() : null;
    const html = '<!doctype html>\n<html lang="sa">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
      + '<title>' + U.escHtml(title) + '</title>\n'
      + '<meta name="generator" content="Manuscribe ' + U.escHtml(ME.VERSION) + '">\n'
      + (font ? '<!-- The font embedded below is Tiro Devanagari Sanskrit.\n' + font.licence.replace(/--+/g, '-') + '\n-->\n'
        + "<style>@font-face { font-family: 'Tiro Devanagari Sanskrit'; src: url('data:font/ttf;base64," + font.base64 + "') format('truetype'); }</style>\n" : '')
      + '<style>' + ME.FOLIO_CSS + VIEW_CSS + '</style>\n</head>\n<body>\n'
      + '<header class="view-bar"><span class="view-title">' + U.escHtml(title + (m.author ? ' — ' + m.author : '')) + '</span>'
      + '<select id="jump" title="Go to a folio side">' + options + '</select></header>\n'
      // the script first, then each folio with a line that sizes it as soon as it is read
      + '<main>\n<script>\nwindow.ME = {};\n(' + inScript(ME.folioLayoutSource.toString()) + ')(window.ME);\n(' + inScript(viewer.toString()) + ')();\n</' + 'script>\n'
      + legend + leaves.map((l) => l + '<script>__leaf(document.currentScript.previousElementSibling)</' + 'script>').join('\n') + '\n<script>__ready()</' + 'script>\n</main>\n'
      + '<footer class="made">' + U.escHtml((m.title || 'Transcription') + (m.siglum ? ' (' + m.siglum + ')' : '') + ' · exported ' + new Date().toISOString().slice(0, 10) + ' · Made with Manuscribe ' + ME.VERSION) + '</footer>\n'
      + '</body>\n</html>\n';
    // font: false only where the page needed Tiro and could not have it
    return { html, folios: entries.length, font: !needs || !!font };
  };
})(window.ME);
