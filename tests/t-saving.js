// Saving: a change typed is saved 700 ms after it, as always; a change recognition makes, side after side
// (App.changedLater), waits for its minute (App.SAVE_WHILE_READING_MS, shortened here), the status bar saying so, and
// is saved at once by App.flush (leaving the page, going to the start screen) or by opening another project, so that
// nothing read is lost. A long manuscript read in the background is so saved once a minute, not after each side: every
// save writes the whole project, and writing it after each side took Safari's memory to its limit.
const { launch, checks, sleep, crashed } = require('./h');
(async () => {
  const { browser, page } = await launch('saving');
  const T = checks('Saving while recognition reads');
  try {
    // two transcriptions, the first opened; every write of a project counted
    await page.evaluate(async () => {
      const { Model, Store, App } = ME;
      const make = async (title) => {
        const p = Model.upgrade(Model.newProject({ meta: { title, siglum: title, textLang: 'sa-Deva' }, layoutType: 'linear', lines: { main: 2 }, folios: {} }));
        p.pdf = { name: 'x.pdf', pages: 2 };
        p.pages = {};
        for (const l of Model.entries(p).map((e) => e.label)) p.pages[l] = { boxes: { main: ['', ''] } };
        await Store.putProject(p);
        return p.id;
      };
      window.__ids = [await make('A'), await make('B')];
      await App.open(window.__ids[0]);
    });
    await sleep(800);
    // the autosave App.open leaves waiting is let go first, and only then are writes counted: on a slow computer
    // it may still be in hand when the reads begin, and would pass for recognition's own write
    await page.evaluate(async () => {
      ME.App.flush();
      for (let i = 0; i < 300 && ME.App.saveState !== 'saved'; i++) await new Promise((r) => setTimeout(r, 10));
      window.__writes = [];
      const put = ME.Store.putProject;
      ME.Store.putProject = function (p) { window.__writes.push({ id: p.id, at: performance.now(), text: JSON.stringify(p.pages) }); return put.apply(this, arguments); };
    });
    const status = () => page.evaluate(() => ({ text: document.getElementById('save-status').textContent, cls: document.getElementById('save-status').className, state: ME.App.saveState }));
    const writes = () => page.evaluate(() => window.__writes.length);
    const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(50); } return false; };
    // a line "read" on each of five sides, one after another, as recognition places them
    const read = (k) => page.evaluate((k) => {
      const A = ME.App, label = A.entries[k % A.entries.length].label;
      A.project.pages[label].boxes.main[0] = 'पठितम् ' + k;
      A.changedLater();
    }, k);

    // a wait longer than the reads can take even on a slow computer; the save is then waited for, not counted down
    await page.evaluate(() => { ME.App.SAVE_WHILE_READING_MS = 6000; window.__writes = []; });
    for (let k = 0; k < 5; k++) { await read(k); await sleep(200); }
    await sleep(700);
    const during = { writes: await writes(), status: await status() };
    T.check('lines read side after side are not saved after each side: none written in the first second and a half, the status bar saying “Saving each minute”',
      during.writes === 0 && during.status.state === 'later' && during.status.text === 'Saving each minute' && /later/.test(during.status.cls), during);
    await waitFor(async () => (await writes()) > 0, 12000);
    await waitFor(async () => (await status()).state === 'saved', 2000);
    const after = await page.evaluate(() => window.__writes.map((w) => ({ id: w.id, has: /पठितम् 4/.test(w.text) })));
    T.check('once the wait is over, all of them are saved in one write', after.length === 1 && after[0].has && (await status()).state === 'saved', after);

    // a change typed meanwhile: saved as soon as ever (700 ms), recognition's with it
    await page.evaluate(() => { window.__writes = []; ME.App.SAVE_WHILE_READING_MS = 60000; });
    await read(5);
    await page.evaluate(() => { const A = ME.App, label = A.entries[1].label; A.project.pages[label].boxes.main[1] = 'टङ्कितम्'; A.changed(); });
    await sleep(1200);
    const typed = await page.evaluate(() => window.__writes.map((w) => ({ typed: /टङ्कितम्/.test(w.text), read: /पठितम् 5/.test(w.text) })));
    T.check('a change typed while recognition reads is saved within a second, with what was read', typed.length === 1 && typed[0].typed && typed[0].read, typed);
    await sleep(500);
    T.check('and no second write follows for recognition\'s change it took with it', (await writes()) === 1, await writes());

    // waiting for its minute, then the page left (App.flush): saved at once
    await page.evaluate(() => { window.__writes = []; });
    await read(6);
    await page.evaluate(() => ME.App.flush());
    await sleep(300);
    T.check('a change waiting for its minute is saved at once when the page is left or hidden (App.flush)', (await writes()) === 1 && (await status()).state === 'saved', await writes());

    // waiting, then another project opened: the one open until then saved first
    await page.evaluate(() => { window.__writes = []; });
    await read(7);
    const opened = await page.evaluate(async () => {
      const first = ME.App.project.id;
      await ME.App.open(window.__ids[1]);
      const kept = await ME.Store.getProject(first);
      return { saved: window.__writes.some((w) => w.id === first), kept: JSON.stringify(kept.pages).includes('पठितम् 7') };
    });
    T.check('opening another project saves the one open until then, with what was waiting', opened.saved && opened.kept, opened);
    T.done(page);
  } finally { await browser.close(); }
})().catch(crashed);
