// The block window follows the manuscript order across layers, and applies minimal variation to base-text blocks too.
const { launch, sleep, checks, crashed } = require('./h');

(async () => {
  const T = checks('Layered block navigation');
  const { browser, page } = await launch('layer-navigation', { level: 'simple', fonts: 'none' });
  const setup = await page.evaluate(async () => {
    const { Model, Store, Edition, Collate, CollateEdit, LayerIds, CollateView } = ME;
    const texts = {
      A: [
        ['c1.1-0', 'प्रस्तावना'],
        ['b1.1', 'श्रीरामः'],
        ['c1.1-1', 'त्कारकारिशास्त्रप्रकरविस्मायितविशुद्धबुद्ध्यृद्धिमहर्द्धिकानेकच्छे'],
      ],
      B: [
        ['c1.1-0', 'प्रस्तावना'],
        ['b1.1', 'श्रीरामम्'],
        ['c1.1-1', 'त्कारकारिशास्त्रप्रकरविस्मायित्विशुद्धबुद्ध्यृद्धिमहर्द्धिकानेकच्छे'],
      ],
    };
    const ed = Edition.create('Layer order');
    const list = [];
    for (const [siglum, blocks] of Object.entries(texts)) {
      const p = Model.upgrade(Model.newProject({ meta: { title: siglum, siglum, textLang: 'sa-Deva' }, layoutType: 'linear', lines: { main: 1 }, folios: {} }));
      p.pages = { '1r': { boxes: { main: [blocks.map(([id, text]) => '<x-marker type="p-start" id="' + id + '"/>' + text + '<x-marker type="p-end"/>').join('')] } } };
      await Store.putProject(p);
      const w = { siglum, projectId: p.id, streams: {} };
      ed.witnesses.push(w);
      list.push({ w, p });
    }
    ed.trust = ['A', 'B'];
    Edition.syncLayers(ed, list);
    await Store.putEdition(ed);
    const baseWork = LayerIds.workId('b'), commentaryWork = LayerIds.workId('c');
    await Collate.run(ed, list, baseWork, {});
    await Collate.run(ed, list, commentaryWork, {});
    const base = (await Store.getCollation(Collate.keyOf(ed.id, baseWork, 'b1.1'))).table;
    const baseProposal = CollateEdit.proposal(base, ed.trust);
    const order = Edition.manuscriptOrder(ed, list).map((x) => x.id);
    CollateView.work = CollateView.ALL;
    CollateView.open(ed, list, commentaryWork, 'c1.1-0', () => {});
    return { order, base: baseProposal.units.map((u) => ({ text: u.text, differs: u.differs, readings: u.groups.map((g) => g.form.text) })) };
  });
  await sleep(900);
  T.check('the register orders introduction, base and following commentary as written', setup.order.join(',') === 'c1.1-0,b1.1,c1.1-1', setup.order);
  const baseDifference = setup.base.find((u) => u.differs);
  T.check('a short difference in the base text is split to its differing akṣaras', !!baseDifference && baseDifference.readings.includes('मः') && baseDifference.readings.includes('मम्') && setup.base.filter((u) => u.differs).length === 1, setup.base);
  await page.evaluate(() => document.querySelector('[data-action="block-next"]').click());
  await sleep(800);
  const firstNext = await page.evaluate(() => document.querySelector('.modal-head h2').textContent);
  T.check('Block › goes from the first commentary to the base block', /Collation: b1\.1/.test(firstNext), firstNext);
  await page.keyboard.press(']');
  await sleep(800);
  const secondNext = await page.evaluate(() => document.querySelector('.modal-head h2').textContent);
  T.check('] goes from the base block to the commentary after it', /Collation: c1\.1-1/.test(secondNext), secondNext);
  T.done(page);
  await browser.close();
})().catch(crashed);
