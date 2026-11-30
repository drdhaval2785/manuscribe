// Layouts of the codex (30 November 2026): two columns (the first column the main block, the second col2, one text
// running from the one into the other, <cb n="a"/> and <cb n="b"/> in the TEI) and a glossed page (the main text with a
// gloss above its lines, and a gloss in the margins round it: top, left, right, bottom); and a PDF page showing two
// folio sides side by side, an opening, left then right or right then left. The blocks where they lie, the typing
// area's blocks and rows, Tab between a line and its gloss, the TEI out and back in (a side needing either layout given
// it on import), and recognition's rows of a two-column side divided between its columns.
const { launch, sleep, checks } = require('./h');

(async () => {
  const T = checks('Layouts of the codex');
  const { browser, page } = await launch('codex');
  try {
    const unit = await page.evaluate(() => {
      const { Model, Export, Importer } = ME, out = [], ok = (n, c, x) => out.push([n, !!c, x]);
      const L = Model.LAYOUTS;
      ok('the layouts offered: linear, tripāṭha, pañcapāṭha, interlinear, and now two columns and glossed',
        ['linear', 'tripatha', 'pancapatha', 'interlinear', 'columns', 'glossed'].every((k) => L[k]) && L.columns.streams.length === 1 && L.columns.streams[0].boxes.join() === 'main,col2'
        && L.glossed.streams.map((s) => s.key + ':' + s.boxes.join('+')).join(' ') === 'main:main gloss:gloss commentary:top+left+right+bottom', Object.keys(L));
      const d = Model.defaultBoxes('columns', { main: 30, col2: 30 });
      ok('two columns side by side, of one width, a gutter between', d.main[0] + d.main[2] < d.col2[0] && Math.abs(d.main[2] - d.col2[2]) < 1e-9 && d.main[1] === d.col2[1] && d.main[3] === d.col2[3], d);
      const g = Model.defaultBoxes('glossed', { top: 4, left: 20, main: 10, right: 20, bottom: 4 });
      ok('a glossed page: the main text in the centre, the gloss blocks round it', g.left[0] + g.left[2] <= g.main[0] && g.main[0] + g.main[2] <= g.right[0] && g.top[1] + g.top[3] <= g.main[1] && g.main[1] + g.main[3] <= g.bottom[1], g);
      ok('the blocks named as a codex names them: First column, Second column; Left gloss', Model.boxLabel('columns', 'main') === 'First column' && Model.boxLabel('columns', 'col2') === 'Second column' && Model.boxLabel('glossed', 'left') === 'Left gloss' && Model.boxLabel('linear', 'main') === 'Main text');
      // a line's place: in the second column; a glossed line and its gloss in the main block
      const q = Model.newProject({ layoutType: 'columns', lines: { main: 10, col2: 10 }, pdf: { name: 'x.pdf', pages: 1 } }), e = Model.entries(q)[0];
      q.layout.regions['0'] = { leaf: [0, 0, 1, 1], boxes: { main: [0.1, 0.1, 0.35, 0.8], col2: [0.55, 0.1, 0.35, 0.8] } };
      const c0 = Model.lineRect(q, e, 'col2', 0);
      ok('a line of the second column lies in the second column', Math.abs(c0[0] - 0.55) < 1e-9 && Math.abs(c0[3] - 0.08) < 1e-9, c0);
      const r = Model.newProject({ layoutType: 'glossed', lines: { main: 10, top: 2, left: 10, right: 10, bottom: 2 }, pdf: { name: 'x.pdf', pages: 1 } }), e2 = Model.entries(r)[0];
      r.layout.regions['0'] = { leaf: [0, 0, 1, 1], boxes: { main: [0.2, 0.2, 0.6, 0.6] } };
      const gl = Model.lineRect(r, e2, 'gloss', 3), ml = Model.lineRect(r, e2, 'main', 3);
      ok('a glossed line\'s gloss lies just above it, in the main block', gl[1] < ml[1] && gl[1] + gl[3] > ml[1] && gl[0] === ml[0], [gl, ml]);
      // openings
      const halves = (h) => { const p = Model.newProject({ folios: { sidesPerPage: 2, halves: h }, pdf: { name: 'x.pdf', pages: 2 } }); return Model.entries(p).slice(0, 2).map((x) => [x.label, Model.defaultLeaf(x).join(','), Model.halfName(x)]); };
      const tb = halves('tb'), lr = halves('lr'), rl = halves('rl');
      ok('two folio sides on a page: upper and lower halves as before; an opening left then right; or right then left',
        tb[0][1] === '0,0,1,0.5' && tb[1][1] === '0,0.5,1,0.5' && lr[0][1] === '0,0,0.5,1' && lr[1][1] === '0.5,0,0.5,1' && lr[0][2] === 'left'
        && rl[0][1] === '0.5,0,0.5,1' && rl[1][1] === '0,0,0.5,1' && rl[0][2] === 'right' && rl[0][0] === '1r' && rl[1][0] === '1v', { tb, lr, rl });
      // TEI out and back in
      const body = (x) => x.split('<body>')[1];
      const cases = {
        columns: [{ main: 2, col2: 2 }, { '1r': { boxes: { main: ['<x-marker type="p-start" id="p1"/>In principio erat ', 'uerbum et uer'], col2: ['bum erat apud ', 'deum.<x-marker type="p-end"/> '] } } }],
        glossed: [{ top: 1, left: 1, main: 2, right: 1, bottom: 1 }, { '1r': { boxes: { main: ['<x-marker type="p-start" id="p1"/>Tres quidem sunt ', 'coniugationes.<x-marker type="p-end"/> '], gloss: ['scilicet ', 'uerborum '], left: ['<x-marker type="p-start" id="c1"/>Glosa in margine ', ''], right: ['dextra '], top: ['supra '], bottom: ['infra<x-marker type="p-end"/> '] } } }],
      };
      for (const [type, [lines, pages]] of Object.entries(cases)) {
        const p = Model.upgrade(Model.newProject({ meta: { title: 'T', siglum: 'T' }, layoutType: type, lines, folios: {} }));
        p.pdf = { name: 'x', pages: 2 }; p.pages = pages;
        const x1 = Export.build(p, {}).xml;
        const f = Model.upgrade(Model.newProject({ meta: { title: 'i' }, layoutType: type, lines, folios: {} }));
        f.pdf = { name: 'x', pages: 2 };
        Importer.apply(f, Importer.parse(x1, {}), '1r', { fresh: true });
        // read into a linear project, the side is given the layout it needs
        const lin = Model.upgrade(Model.newProject({ meta: { title: 'l' }, layoutType: 'linear', lines: { main: 4 }, folios: {} }));
        lin.pdf = { name: 'x', pages: 2 };
        Importer.apply(lin, Importer.parse(x1, {}), '1r', { fresh: true });
        out.push([type + ': out and back in gives the same TEI' + (type === 'columns' ? ', the columns' + "'" + ' breaks a and b' : ', the gloss, the marginal gloss in its blocks'),
          body(x1) === body(Export.build(f, {}).xml) && (type !== 'columns' || (/<cb n="a"\/>/.test(x1) && /<cb n="b"\/>/.test(x1))) && Model.pageLayout(lin, '1r') === type,
          { same: body(x1) === body(Export.build(f, {}).xml), got: Model.pageLayout(lin, '1r'), cbs: [...x1.matchAll(/<cb n="(\w+)"/g)].map((m) => m[1]).join(',') }]);
      }
      // recognition's rows of a two-column side, divided between its columns
      const row = (x0, x1, y) => ({ baseline: [[x0, y], [x1, y]], text: x0 + '' });
      const res = ME.RecogView.columnsOf({ boxes: { main: [row(10, 100, 10), row(10, 98, 20), row(130, 220, 10), row(128, 222, 20), row(131, 219, 30)] } });
      const one = ME.RecogView.columnsOf({ boxes: { main: [row(10, 100, 10), row(12, 96, 20)] } });
      ok('recognition\'s rows of a two-column side go to the column they lie in, in their order; a side with one column written keeps them all in the first',
        res.boxes.main.map((x) => x.text).join() === '10,10' && res.boxes.col2.map((x) => x.text).join() === '130,128,131' && !(one.boxes.col2 && one.boxes.col2.length), { res: [res.boxes.main.length, res.boxes.col2.length] });
      return out;
    });
    for (const [n, ok, x] of unit) T.check(n, ok, x);

    // the typing area: a two-column side, then a glossed side
    await page.setViewport({ width: 1280, height: 800 });
    const typing = await page.evaluate(async () => {
      const { Model } = ME, out = {};
      const p = Model.newProject({ meta: { title: 'Codex', siglum: 'C', script: 'la-Latn', textLang: 'la' }, layoutType: 'columns', lines: { main: 3, col2: 3 }, folios: {} });
      p.pages = { '1r': { boxes: { main: ['In principio', 'erat uerbum', ''], col2: ['et uerbum', 'erat apud', 'deum'] } } };
      await ME.Store.putProject(p);
      await ME.App.open(p.id);
      await new Promise((r) => setTimeout(r, 400));
      const box = (b) => document.querySelector('.box-' + b), rect = (b) => box(b) && box(b).getBoundingClientRect();
      out.columns = { boxes: [...document.querySelectorAll('.folio .box')].map((x) => x.dataset.box).join(), side: rect('main') && rect('col2') && rect('main').right <= rect('col2').left && Math.abs(rect('main').top - rect('col2').top) < 2,
        tags: [...document.querySelectorAll('.box-tag-name')].map((x) => x.textContent).join('|'), lines: document.querySelectorAll('.box-col2 .line').length };
      const P = ME.App.project;            // (the project as the app keeps it, not the one stored)
      P.layout.type = 'glossed'; P.layout.lines = { top: 1, left: 2, main: 2, right: 2, bottom: 1 };
      P.pages['1r'] = { boxes: { main: ['Tres quidem', 'sunt'], gloss: ['scilicet', ''], left: ['glosa'] } };
      ME.App.changed(); ME.App.rerender();
      await new Promise((r) => setTimeout(r, 400));
      out.glossed = { boxes: [...document.querySelectorAll('.folio .box')].map((x) => x.dataset.box).join(), rows: document.querySelectorAll('.box-main .row').length, gloss: document.querySelectorAll('.box-main .row .line.gloss').length,
        tag: (document.querySelector('.box-main .box-tag-name') || {}).textContent };
      ME.Editor.focusLine('main', 0, 'end');
      const l = ME.Editor.lineEl('main', 0);
      ME.Editor.nextBox(l, 1);
      out.tab1 = ME.Editor.current && ME.Editor.current.box;
      ME.Editor.nextBox(ME.Editor.lineEl('gloss', 0), 1);
      out.tab2 = ME.Editor.current && ME.Editor.current.box;
      return out;
    });
    T.check('a two-column side: its two columns side by side in the typing area, named First and Second column', typing.columns.boxes === 'main,col2' && typing.columns.side && /First column/.test(typing.columns.tags) && /Second column/.test(typing.columns.tags) && typing.columns.lines === 3, typing.columns);
    T.check('a glossed side: the main text in rows of a gloss above each line, the gloss blocks round it; Tab goes from a line to its gloss, then on to the margins',
      typing.glossed.boxes === 'top,left,main,right,bottom' && typing.glossed.rows === 2 && typing.glossed.gloss === 2 && /gloss above/.test(typing.glossed.tag) && typing.tab1 === 'gloss' && typing.tab2 === 'top', typing);

    // the New transcription dialog offers them, and openings
    const dialog = await page.evaluate(async () => {
      ME.App.newProject();
      await new Promise((r) => setTimeout(r, 300));
      const m = document.querySelector('.modal');
      const out = { cards: [...m.querySelectorAll('.layout-card')].map((c) => c.dataset.k).join(), sides: [...m.querySelectorAll('select option')].filter((o) => /side by side/.test(o.textContent)).length };
      // every field within the dialog's width: a long option (two folio sides side by side, read from the right…) does
      // not widen its column past the edge
      const right = m.querySelector('.modal-body').getBoundingClientRect().right;
      out.past = [...m.querySelectorAll('.new-project input, .new-project select')].filter((e) => e.getBoundingClientRect().right > right + 1).map((e) => e.outerHTML.slice(0, 60));
      document.querySelector('.modal .btn.ghost').click();
      return out;
    });
    T.check('New transcription offers two columns and glossed beside the others, and pages showing two sides side by side', /columns/.test(dialog.cards) && /glossed/.test(dialog.cards) && dialog.sides === 2, dialog);
    T.check('New transcription keeps every field within its width (Each PDF page shows, with its long options, too)', !dialog.past.length, dialog.past);
    T.check('no errors in the page', !page.errors.length, page.errors);
  } finally {
    await browser.close();
    T.done();
  }
})();
