// A witness renamed in the Witnesses step keeps what was corrected and decided on it. Three witnesses collated; a
// decision for one of B's readings, a cell of B marked, and a block aligned against B as its base text; B renamed B2
// in the witness table: every table names B2 (its rows, the decision and what each witness read when it was made, the
// cell, the log of corrections, which still undoes and redoes, the base), nothing is aligned again and nothing goes to
// review; the order of trust follows. A siglum that could not be told from another witness's text before or after
// correction (C with ac after it) is refused.
const { launch, sleep, checks } = require('./h');
(async () => {
  const { browser, page } = await launch('rename');
  const T = checks('Renaming a witness');
  await page.evaluate(async () => {
    const { Model, Store, Edition } = ME;
    const P = (id) => '<x-marker type="p-start" id="' + id + '"/>', END = '<x-marker type="p-end"/>';
    const texts = { A: ['the quick brown fox jumps', 'over the lazy dog today'], B: ['the quick red fox jumps', 'over a lazy dog today'], C: ['the quick brown fox leaps', 'over the lazy dog today'] };
    const ed = Edition.create('Rename');
    for (const [s, [one, two]] of Object.entries(texts)) {
      const L = [P('p1') + one + ' ' + END, P('p2') + two + ' ' + END];
      const p = Model.upgrade(Model.newProject({ meta: { title: s, siglum: s, textLang: 'en' }, layoutType: 'linear', lines: { main: L.length }, folios: {} }));
      p.pdf = { name: s + '.pdf', pages: 1 }; p.pages = { '1r': { boxes: { main: L } } };
      await Store.putProject(p);
      ed.witnesses.push({ siglum: s, projectId: p.id, streams: {} });
    }
    ed.trust = ['A', 'B', 'C'];
    ed.collate = { blocks: { 'main\u0000p2': { engine: 'base', base: 'B' } } };    // the second block against B
    await Store.putEdition(ed);
    ME.Edition.stepOf[ed.id] = 'witnesses';
    await Edition.show(ed.id);
  });
  await sleep(600);

  const before = await page.evaluate(async () => {
    const { Store, Collate, CollateEdit: E, Edition } = ME;
    const ed = Edition.current;
    const list = await Promise.all(ed.witnesses.map(async (w) => ({ w, p: ME.Model.upgrade(await Store.getProject(w.projectId)) })));
    await Collate.run(ed, list, 'main', {});
    const r = Object.fromEntries((await Store.listCollations(ed.id)).map((x) => [x.unit, x]));
    const t = r.p1.table;
    // B's reading chosen where the witnesses differ
    const u = E.proposal(t, Collate.trustOrder(ed)).units.find((x) => x.groups.length > 1 && x.groups.some((g) => g.members.some((m) => m.label === 'B')));
    const quote = {};
    for (const g of u.groups) for (const m of g.members) quote[m.label] = m.text;
    E.perform(t, { op: 'decide', from: u.fromId, to: u.toId, type: 'selectio', label: 'B', quote });
    await Collate.saveTable(ed, r.p1);
    // and, in the second block, a cell where B has nothing marked illegible
    const t2 = r.p2.table, hasB = new Set(t2.states.B.cols), c = t2.colIds.find((id, k) => !hasB.has(k));
    if (c !== undefined) { E.perform(t2, { op: 'state', label: 'B', from: c, to: c, state: 'illeg' }); await Collate.saveTable(ed, r.p2); }
    return { key: u.key, cell: c !== undefined, ops: t.ops.length + t2.ops.length, base: t2.params.aligner.base,
      review: [t, t2].reduce((n, x) => n + (x.review || []).length + E.proposal(x, Collate.trustOrder(ed)).count.review, 0) };
  });
  T.check('collated, with a decision for B\'s reading and a cell of B marked, nothing waiting for review; the second block aligned against B',
    !!before.key && before.cell && before.ops === 2 && before.base === 'B' && before.review === 0, before);

  // B renamed B2 in the witness table, as the editor does it
  await page.evaluate(() => {
    const box = [...document.querySelectorAll('input[aria-label="Siglum"]')].find((i) => i.value === 'B');
    box.value = 'B2';
    box.dispatchEvent(new Event('change'));
  });
  for (let k = 0; k < 100 && !(await page.evaluate(() => ME.Edition.current.witnesses.some((w) => w.siglum === 'B2'))); k++) await sleep(50);
  await sleep(300);

  const after = await page.evaluate(async (key) => {
    const { Store, Collate, CollateEdit: E, Edition } = ME;
    const ed = Edition.current;
    const list = await Promise.all(ed.witnesses.map(async (w) => ({ w, p: ME.Model.upgrade(await Store.getProject(w.projectId)) })));
    const again = await Collate.run(ed, list, 'main', {});
    const r = Object.fromEntries((await Store.listCollations(ed.id)).map((x) => [x.unit, x]));
    const t = r.p1.table, t2 = r.p2.table, d = t.decisions.find((x) => x.key === key && x.status === 'accepted');
    const named = (tb) => JSON.stringify([tb.order, Object.keys(tb.states), tb.ops, tb.base, tb.decisions, tb.cells, tb.picks, tb.links]);
    // each block's correction undone and done again: the log replayed from its snapshot, by the new name
    const undo = (() => {
      try {
        E.undo(t); const noDecision = !t.decisions.some((x) => x.key === key && x.status === 'accepted'); E.redo(t);
        E.undo(t2); const noCell = !(t2.cells && t2.cells.B2); E.redo(t2);
        return noDecision && t.decisions.some((x) => x.key === key && x.status === 'accepted' && x.label === 'B2') && noCell && !!(t2.cells && t2.cells.B2);
      } catch (e) { return String(e.message); }
    })();
    return {
      sigla: ed.witnesses.map((w) => w.siglum), trust: ed.trust,
      rows: Object.keys(t.states).sort(), stateSiglum: t.states.B2 && t.states.B2.siglum, seen: Object.keys(r.p1.seen).sort(),
      decision: d && { label: d.label, quote: Object.keys(d.quote || {}).sort() }, cell: !!(t2.cells && t2.cells.B2),
      oldName: [named(t), named(r.p2.table)].some((s) => /"B"|"Bac"|"Bpc"/.test(s)),
      edBase: ed.collate.blocks['main\u0000p2'].base, tableBase: r.p2.table.params.aligner.base,
      kept: again.kept.slice().sort(), done: again.done, undo,
      review: [t, t2].reduce((n, x) => n + (x.review || []).length + E.proposal(x, Collate.trustOrder(ed)).count.review, 0),
    };
  }, before.key);
  T.check('renamed B2: the edition and the order of trust name B2', after.sigla.join() === 'A,B2,C' && after.trust.join() === 'A,B2,C', after);
  T.check('every table names B2: its rows and what they were read from, the decision and what each witness read when it was made, the marked cell, the log of corrections; B nowhere',
    after.rows.join() === 'A,B2,C' && after.stateSiglum === 'B2' && after.seen.join() === 'A,B2,C' && after.decision && after.decision.label === 'B2' && after.decision.quote.join() === 'A,B2,C' && after.cell && !after.oldName, after);
  T.check('the block aligned against B is aligned against B2, in the edition and in its table', after.edBase === 'B2' && after.tableBase === 'B2', after);
  T.check('Collate after the rename aligns nothing again, keeps the decision accepted and sends nothing to review', after.kept.join() === 'p1,p2' && after.done.length === 0 && after.review === 0, after);
  T.check('the corrections still undo and redo after the rename', after.undo === true, after.undo);

  // a siglum that could not be told from another's text before or after correction
  await page.evaluate(() => {
    const box = [...document.querySelectorAll('input[aria-label="Siglum"]')].find((i) => i.value === 'A');
    box.value = 'Cac';
    box.dispatchEvent(new Event('change'));
  });
  await sleep(300);
  const refused = await page.evaluate(() => ({ sigla: ME.Edition.current.witnesses.map((w) => w.siglum), box: [...document.querySelectorAll('input[aria-label="Siglum"]')].map((i) => i.value) }));
  T.check('a siglum that is another\'s with ac or pc after it (Cac) is refused, and the box shows the siglum again', refused.sigla.join() === 'A,B2,C' && refused.box.includes('A'), refused);

  T.done(page);
  await browser.close();
})().catch((e) => { console.log('  FAIL crashed :: ' + e.stack); process.exitCode = 1; });
