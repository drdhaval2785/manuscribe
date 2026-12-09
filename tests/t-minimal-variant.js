// A long Devanagari compound should mark only the differing akṣaras and anchor its apparatus there.
const { launch, sleep, checks, crashed } = require('./h');

(async () => {
  const T = checks('Minimal differences in long compounds');
  const { browser, page } = await launch('minimal-variant', { level: 'simple', fonts: 'none' });
  const result = await page.evaluate(async () => {
    const { Model, Store, Edition, Collate, CollateEdit, Release, Apparatus, PrintHTML, CollateView } = ME;
    const readings = {
      A: 'त्कारकारिशास्त्रप्रकरविस्मायितविशुद्धबुद्ध्यृद्धिमहर्द्धिकानेकच्छे',
      B: 'त्कारकारिशास्त्रप्रकरविस्मायित्विशुद्धबुद्ध्यृद्धिमहर्द्धिकानेकच्छे',
    };
    const ed = Edition.create('Minimal variation');
    const list = [];
    for (const [siglum, text] of Object.entries(readings)) {
      const p = Model.upgrade(Model.newProject({ meta: { title: siglum, siglum, textLang: 'sa-Deva' }, layoutType: 'linear', lines: { main: 1 }, folios: {} }));
      p.pages = { '1r': { boxes: { main: ['<x-marker type="p-start" id="b1"/>' + text + '<x-marker type="p-end"/>'] } } };
      await Store.putProject(p);
      const w = { siglum, projectId: p.id, streams: {} };
      ed.witnesses.push(w);
      list.push({ w, p });
    }
    ed.trust = ['A', 'B'];
    await Store.putEdition(ed);
    await Collate.run(ed, list, 'main', {});
    const table = (await Store.getCollation(Collate.keyOf(ed.id, 'main', 'b1'))).table;
    const proposal = CollateEdit.proposal(table, ed.trust);
    const built = (await Release.works(ed, list))[0].built[0];
    const entry = built.entries.find((e) => e.lemma === 'तवि');
    const printed = PrintHTML.data(ed, list, [built], { bare: true }).blocks[0].html;
    CollateView.open(ed, list, 'main', 'b1', () => {});
    window.__minimal = { ed, list };
    return {
      units: proposal.units.map((u) => ({ text: u.text, differs: u.differs, readings: u.groups.map((g) => g.form.text) })),
      entry: entry && { lemma: entry.lemma, readings: entry.readings.map((r) => r.text), inside: entry.inside, printed: Apparatus.format(ed, entry).replace(/<[^>]+>/g, '') },
      anchors: Apparatus.anchors(built),
      printedText: printed,
    };
  });
  await sleep(900);
  const shown = await page.evaluate(() => [...document.querySelectorAll('.ct-text .ct-u')].map((x) => ({ text: x.textContent, className: x.className })));
  const variation = result.units.find((u) => u.differs);
  T.check('the long compound is split into shared text and the minimal variant', result.units.length === 3 && result.units.filter((u) => u.differs).length === 1 && variation && variation.readings.includes('तवि') && variation.readings.includes('त्वि'), result.units);
  T.check('the text view highlights only तवि / त्वि', shown.length === 3 && shown[1].text === 'तवि' && /d-trust/.test(shown[1].className) && /d-same/.test(shown[0].className) && /d-same/.test(shown[2].className), shown);
  T.check('the apparatus cites the two minimal readings with word-internal hyphens', !!result.entry && result.entry.lemma === 'तवि' && result.entry.readings.length === 1 && result.entry.readings[0] === 'त्वि' && result.entry.inside.left && result.entry.inside.right && /-तवि-/.test(result.entry.printed) && /-त्वि-/.test(result.entry.printed), result.entry);
  T.check('the apparatus anchor follows the minimal lemma in the edited text', result.anchors.text.includes('तवि') && result.anchors.anchors.length === 1 && result.anchors.anchors[0].at === result.anchors.text.indexOf('तवि') + 'तवि'.length, result.anchors);
  T.check('the printed text places its superscript directly after the minimal variant', /तवि<span class="an" data-k="\d+"><sup>\d+<\/sup><\/span>/.test(result.printedText), result.printedText);
  T.done(page);
  await browser.close();
})().catch(crashed);
