// A manuscript in a script written from right to left (Model.rtl: Arabic, Hebrew, Syriac…): its lines run from right to
// left in the typing area (dir="rtl" on each), and the arrow keys move the caret as they point, ← on through the line
// and → back, though the editor moves it itself in the order the letters are written; at the line's end ← goes on to
// the next line. A manuscript in the Latin script keeps its lines as they were.
const { launch, checks } = require('./h');

(async () => {
  const T = checks('lines running right to left');
  const { browser, page } = await launch('rtl');
  try {
    await page.setViewport({ width: 1280, height: 800 });
    const open = (script, lines) => page.evaluate(async (script, lines) => {
      const { Model } = ME;
      const p = Model.newProject({ meta: { title: 'RTL', siglum: 'R', script, textLang: script.split('-')[0] }, layoutType: 'linear', lines: { main: lines.length }, folios: {} });
      p.pages = { '1r': { boxes: { main: lines } } };
      await ME.Store.putProject(p);
      await ME.App.open(p.id);
      await new Promise((r) => setTimeout(r, 400));
      const ls = [...document.querySelectorAll('.box-main .line')];
      return { dirs: ls.map((l) => l.dir || '').join(','), align: ls[0] && getComputedStyle(ls[0]).direction, rtl: Model.rtl(ME.App.project), persian: Model.scriptRtl('fa'), hebrew: Model.scriptRtl('he-Hebr'), latin: Model.scriptRtl('la-Latn') };
    }, script, lines);

    const ar = await open('ar-Arab', ['بسم الله', 'الرحمن']);
    T.check('an Arabic manuscript\'s lines run right to left (dir="rtl", direction rtl); Persian by its language, Hebrew by its tag, are written so too, Latin not',
      ar.dirs === 'rtl,rtl' && ar.align === 'rtl' && ar.rtl && ar.persian && ar.hebrew && !ar.latin, ar);

    const caret = () => page.evaluate(() => ({ box: ME.Editor.current && ME.Editor.current.box, i: ME.Editor.current && ME.Editor.current.i, off: ME.Editor.caretOffset(document.activeElement.closest('.line')) }));
    await page.evaluate(() => ME.Editor.focusLine('main', 0, 'start'));
    await page.keyboard.press('ArrowLeft');
    const a1 = await caret();
    await page.keyboard.press('ArrowLeft');
    const a2 = await caret();
    await page.keyboard.press('ArrowRight');
    const a3 = await caret();
    await page.evaluate(() => ME.Editor.focusLine('main', 0, 'end'));
    await page.keyboard.press('ArrowLeft');
    const a4 = await caret();
    T.check('← moves the caret on through a right-to-left line, → back; at the line\'s end ← goes on to the next line',
      a1.off === 1 && a2.off === 2 && a3.off === 1 && a4.i === 1 && a4.off === 0, { a1, a2, a3, a4 });

    const la = await open('la-Latn', ['In principio', 'erat uerbum']);
    await page.evaluate(() => ME.Editor.focusLine('main', 0, 'start'));
    await page.keyboard.press('ArrowRight');
    const b1 = await caret();
    T.check('a Latin manuscript\'s lines are as they were: no dir, → on through the line', la.dirs === ',' && la.align === 'ltr' && !la.rtl && b1.off === 1, { la, b1 });
    T.check('no errors in the page', !page.errors.length, page.errors);
  } finally {
    await browser.close();
    T.done();
  }
})();
