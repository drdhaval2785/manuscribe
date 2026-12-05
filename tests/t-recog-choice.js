// Two models for one language stay installed; choosing one is per language-script pair and does not replace the other.
const crypto = require('crypto'), http = require('http');
const { launch, checks, crashed } = require('./h');
const T = checks('recognition pack choice and side-by-side storage');

const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
const bytes = (s) => Buffer.from(s);
const runtimeId = 'onnxruntime-web-1.31.1';
const runtime = {
  js: bytes('test runtime javascript'),
  wasm: bytes('test runtime wasm'),
};
const makePack = (id, created, mark) => {
  const contents = {
    'segmenter.onnx': bytes('segmenter ' + mark),
    'recogniser.onnx': bytes('recogniser ' + mark),
    'pipeline.json': bytes('{}'),
    'recogniser_chars.json': bytes('[]'),
  };
  const file = (name) => ({ sha256: hash(contents[name]), bytes: contents[name].length });
  const manifest = {
    pack: id, created, script: 'sa-Deva', pipeline_version: 1, spacer_version: null,
    needs: { runtime: runtimeId }, licence: 'MIT',
    models: {
      segmenter: Object.assign({ file: 'segmenter.onnx', run: 'Test segmenter' }, file('segmenter.onnx')),
      recogniser: Object.assign({ file: 'recogniser.onnx', run: 'Test recogniser', chars: 'recogniser_chars.json' }, file('recogniser.onnx')),
    },
    files: { 'pipeline.json': file('pipeline.json'), 'recogniser_chars.json': file('recogniser_chars.json') },
  };
  return { id, created, script: 'sa-Deva', pipeline_version: 1, needs: { runtime: runtimeId }, manifest, contents };
};
const packs = [
  makePack('choice-old', '2026-12-01T00:00:00', 'old'),
  makePack('choice-new', '2026-12-02T00:00:00', 'new'),
];
const runtimeFiles = {
  js: { file: 'runtime.js', sha256: hash(runtime.js), bytes: runtime.js.length },
  wasm: { file: 'runtime.wasm', sha256: hash(runtime.wasm), bytes: runtime.wasm.length },
};
const index = {
  schema: 1, latest: 'choice-new',
  packs: packs.map((p) => ({ id: p.id, manifest: 'packs/' + p.id + '/manifest.json', created: p.created,
    script: p.script, pipeline_version: p.pipeline_version, needs: p.needs })),
  runtimes: { [runtimeId]: { path: 'runtime/', version: '1.31.1', licence: 'MIT', variants: { wasm: runtimeFiles } } },
};
const server = () => {
  const files = new Map([
    ['index.json', Buffer.from(JSON.stringify(index))],
    ['runtime/runtime.js', runtime.js],
    ['runtime/runtime.wasm', runtime.wasm],
  ]);
  for (const p of packs) {
    files.set('packs/' + p.id + '/manifest.json', Buffer.from(JSON.stringify(p.manifest)));
    for (const [name, data] of Object.entries(p.contents)) files.set('packs/' + p.id + '/' + name, data);
  }
  const s = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '');
    const data = files.get(name);
    if (!data) { res.writeHead(404, { 'access-control-allow-origin': '*' }); res.end(); return; }
    res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream' });
    res.end(data);
  });
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)));
};

(async () => {
  const site = await server(), url = 'http://127.0.0.1:' + site.address().port + '/';
  const { browser, page } = await launch('recog-choice', { fonts: 'none', level: 'simple' });
  try {
    const installed = await page.evaluate(async (url) => {
      const P = ME.RecogPack;
      P.savePrefs({ want: 'sa-Deva', packChoices: {}, packDefaults: {} });
      await P.install(url, 'choice-old');
      await P.install(url, 'choice-new');
      const all = await P.installedAll();
      const byId = Object.fromEntries(all.map((r) => [r.pack, r]));
      return {
        packs: all.map((r) => r.pack).sort(),
        distinctKeys: byId['choice-old'].keys.some((k) => k.startsWith('pack/'))
          && byId['choice-new'].keys.some((k) => k.startsWith('pack:sa-Deva:choice-new/')),
        default: (await P.load('sa-Deva')).manifest.pack,
      };
    }, url);
    T.check('installing a second pack for the same language keeps both under separate storage keys',
      installed.packs.join() === 'choice-new,choice-old' && installed.distinctKeys, installed);

    await page.evaluate(async (url) => {
      const P = ME.RecogPack;
      P.setSource(url);
      const host = ME.RecogView.settingsPanel();
      document.body.append(host);
      window.recogChoiceHost = host;
    }, url);
    const waitFor = async (predicate) => {
      for (let i = 0; i < 80; i++) {
        if (await page.evaluate(predicate)) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    const ready = await waitFor(() => {
      const h = window.recogChoiceHost, card = h && h.querySelector('[data-recog="pack"]');
      return card && card.dataset.pack === 'choice-new' && h.querySelector('[data-recog="older"]');
    });
    T.check('the newest usable pack is the system default until the user chooses another', ready
      && await page.evaluate(() => ME.RecogPack.prefs().packDefaults['sa-Deva'] === 'choice-new'), ready);

    await page.evaluate(() => { window.recogChoiceHost.querySelector('[data-recog="older"]').open = true; });
    const oldCardReady = await waitFor(() => !!window.recogChoiceHost.querySelector('[data-pack="choice-old"] [data-action="choose-recog-pack"]'));
    const oldCardState = oldCardReady && await page.evaluate(() => {
      const card = window.recogChoiceHost.querySelector('.recog-pack[data-pack="choice-old"]');
      const fetch = card.querySelector('[data-action="fetch-pack"]');
      return { text: card.textContent, actions: [...card.querySelectorAll('[data-action]')].map((x) => x.dataset.action), disabled: fetch && fetch.disabled };
    });
    T.check('an installed alternative is shown as installed and does not offer a redundant fetch',
      oldCardState && oldCardState.text.includes('in this browser') && oldCardState.disabled, oldCardState);
    if (oldCardReady) await page.evaluate(() => window.recogChoiceHost.querySelector('[data-pack="choice-old"] [data-action="choose-recog-pack"]').click());
    const choseOld = await waitFor(() => {
      const h = window.recogChoiceHost, card = h && h.querySelector('[data-recog="pack"]');
      return card && card.dataset.pack === 'choice-old' && card.querySelector('[data-action="choose-recog-pack"]').disabled;
    });
    const selection = await page.evaluate(async () => ({
      choice: ME.RecogPack.prefs().packChoices['sa-Deva'],
      loaded: (await ME.RecogPack.load('sa-Deva')).manifest.pack,
      retained: (await ME.RecogPack.installedAll()).map((r) => r.pack).sort().join(),
    }));
    T.check('a chosen older pack is remembered and loaded without removing the system default',
      oldCardReady && choseOld && selection.choice === 'choice-old' && selection.loaded === 'choice-old'
        && selection.retained === 'choice-new,choice-old', { oldCardReady, choseOld, selection });

    await page.evaluate(() => window.recogChoiceHost.querySelector('[data-action="default-recog-pack"]').click());
    const reset = await waitFor(() => {
      const card = window.recogChoiceHost && window.recogChoiceHost.querySelector('[data-recog="pack"]');
      return card && card.dataset.pack === 'choice-new' && card.querySelector('[data-action="choose-recog-pack"]').disabled;
    });
    T.check('Use system default clears only this pair’s preference and restores the default model',
      reset && await page.evaluate(async () => !ME.RecogPack.prefs().packChoices['sa-Deva']
        && (await ME.RecogPack.load('sa-Deva')).manifest.pack === 'choice-new'), reset);

    const separate = await page.evaluate(async () => {
      const P = ME.RecogPack, choices = { 'sa-Deva': 'choice-old', 'hi-Deva': 'choice-new' };
      P.savePrefs({ packChoices: choices });
      const sa = await P.load('sa-Deva'), hi = await P.load('hi-Deva');
      await P.remove('sa-Deva', 'choice-old');
      return { sa: sa.manifest.pack, hi: hi.manifest.pack, remaining: (await P.installedAll()).map((r) => r.pack).join() };
    });
    T.check('language-script choices stay independent, and removing one pack leaves the other installed',
      separate.sa === 'choice-old' && separate.hi === 'choice-new' && separate.remaining === 'choice-new', separate);
    T.check('no errors in the page', !page.errors.length, page.errors);
  } finally {
    await browser.close();
    await new Promise((resolve) => site.close(resolve));
    T.done(page);
  }
})().catch(crashed);
