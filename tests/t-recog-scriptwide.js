// The script-wide Devanagari pack is selectable for each Devanagari language without becoming a language of its own.
const { launch, checks, crashed } = require('./h');
const T = checks('script-wide Devanagari recognition pack selection');

(async () => {
  const { browser, page } = await launch('recog-scriptwide', { fonts: 'none', level: 'simple' });
  try {
    const result = await page.evaluate(() => {
      const index = { latest: 'he', packs: [
        { id: 'sa', created: '2026-01-01', script: 'sa-Deva' },
        { id: 'hi', created: '2026-01-02', script: 'hi-Deva' },
        { id: 'wide', created: '2026-01-03', script: 'deva-Deva' },
        { id: 'he', created: '2026-01-04', script: 'he-Hebr' },
      ] };
      const pick = (tag) => {
        const result = ME.RecogView.packsFor(index, tag);
        return [result.latest, result.older.map((pack) => pack.id).join(','), result.sameLanguage].join(':');
      };
      ME.RecogPack.savePrefs({ siteTags: ['deva-Deva'] });
      const tags = ME.RecogView.offered();
      const picks = ['sa-Deva', 'hi-Deva', 'mr-Deva', 'ne-Deva', 'he-Hebr'].map(pick);
      ME.RecogPack.savePrefs({ packChoices: { 'sa-Deva': 'sa', 'hi-Deva': 'hi' } });
      return {
        picks,
        preferred: ['sa-Deva', 'hi-Deva', 'mr-Deva'].map((tag) => ME.RecogView.packsFor(index, tag).selected),
        tag: ME.RecogPack.tagOf({ script: 'deva-Deva' }),
        languages: ME.RecogView.offeredLangs(tags),
        hindiScripts: ME.RecogView.offeredScripts(tags, 'hi'),
      };
    });
    T.check('the script-wide pack is offered for Sanskrit, Hindi, Marathi and Nepali, but not Hebrew',
      result.picks.join(' ') === 'wide:sa:true wide:hi:true wide:hi,sa:true wide:hi,sa:true he::true', result.picks);
    T.check('the script-wide pack keeps its own tag; Hindi, Marathi and Nepali are selectable without a fake Deva language',
      result.tag === 'deva-Deva' && ['hi', 'mr', 'ne'].every((lang) => result.languages.includes(lang))
      && result.hindiScripts.includes('Deva') && !result.languages.includes('deva'), result);
    T.check('a preferred model is remembered separately for each language-script pair; other languages keep the system default',
      result.preferred.join() === 'sa,hi,wide', result.preferred);
  } finally {
    await browser.close();
    T.done(page);
  }
})().catch(crashed);
