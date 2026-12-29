'use strict';
/* The recognition pack: ONNX Runtime Web and the models (segmenter, recogniser, language model, word spacer) with their
   parameters, fetched once from a website (or read from files on disk) and kept in this browser, so that recognition
   then works offline and from a page opened from disk. Nothing is ever sent: the only requests are for the site's
   files. Every file is checked against the SHA-256 its manifest gives before it is kept.

   The site (manuscript_ocr's msocr/site.py writes it; by default the manuscribe-models repository on GitHub Pages):
     index.json                       {schema: 1, latest, packs: [{id, manifest, created, bytes, summary, ...}],
                                       runtimes: {id: {path, version, licence, variants: {webgpu|wasm: {js, wasm}}}}}
                                       (a pack's `bytes` there are its three networks only: plan() gives what it takes)
     packs/<id>/manifest.json         the pack: its models, parameters and their checksums, what each was trained on
     runtime/<id>/...                 ONNX Runtime Web's bundles and WebAssembly, as published on npm
   A pack names the versions of pipeline.json and spacer.json it was made with; Manuscribe reads only the versions its
   own code follows (CODE), and says so for a newer pack.

   A pack is kept in parts (PARTS): the runtime this browser needs, the segmenter and the recogniser, which a side
   cannot be read without (REQUIRED), and the language model and the word spacer, which may be left out (a side is then
   read letter by letter, or not spaced). A file already kept with the same checksum, from this pack or another, is not
   fetched again: a new pack whose segmenter, spacer and runtime are those of the last fetches only what changed.

   source() / setSource(url)          the site this browser fetches from (kept in localStorage)
   catalogue(url)                     -> the site's index.json, its packs marked usable or not
   variant()                          -> 'webgpu' where this browser has a WebGPU adapter, else 'wasm'
   plan(url, packId)                  -> what fetching a pack takes, part by part: {pack, entry, manifest, problem,
                                      runtime: {id, version, licence, variant}, parts: [{part, required, items, bytes,
                                      kept, toFetch}]}: `bytes` the part's size, `toFetch` what of it is not in this
                                      browser yet, `kept` where nothing is
   install(url, packId, onProgress, want)
                                      fetch, check and keep the pack's required parts and, of the optional ones, those
                                      in `want` (every one the pack has where `want` is not given); a part kept before
                                      and not wanted now is let go
   installFiles(files, onProgress)    the same from files chosen on disk (the site's folder, or a pack's files and a
                                      runtime's); a file's relative path (webkitRelativePath) places it; an optional part
                                      whose files are not all among them is left out. The runtime is kept apart from the
                                      packs: it is found by its runtime.json, the site's index.json, or its files' names
                                      and the checksums this Manuscribe knows (KNOWN_RUNTIMES: ONNX Runtime Web's own
                                      dist folder will do); where it is not among the files, the one kept in this browser
                                      is used; failing that, the error has code 'runtime' (Settings then asks for its
                                      folder as well)
   installed()                        -> the record of what is kept, or null
   hasPart(record, part)              whether the record keeps that part (a record kept before parts could be chosen
                                      kept them all)
   keptParts(record)                  -> [{part, required, kept, bytes}]: every part of the pack kept, kept or left out
   load()                             -> what recogworker.js's start() takes: the parts kept, and the language model
                                      only where it is kept and not turned off (prefs().lm === false); `spacer` says
                                      whether there is a word spacer
   remove()                           forget the pack and the runtime
   contribution(url)                  -> the site's contribute.json: where contributed lines go (a GitHub repository whose
                                      issues take them) and the public key that seals them; the last one read is kept,
                                      for a contribution made offline
   A pack of pipeline version 2 carries a language model (manifest.lm.components: files read by recoglm.js, mixed by
   their weights); load() hands its files on, still compressed. A pack of pipeline version 3 may be an outside model
   adapted (manifest.origin "adapted", msocr/adapt.py): its recogniser's `prepare` and `decode` say how its lines are
   made ready and its output read, and a model's `fetch` names where its file is fetched from, where not the site.
   Kept in IndexedDB (database manuscribe-recognition: files, meta), apart from the projects' own database: every
   installed pack has its own record and file prefix, so two models for one language and script stay side by side.
   The first pack keeps the legacy names (`installed`, `pack/…` for Sanskrit); further packs use their tag and pack id.
   The runtime, `runtime/…`, is shared, and same-checksum files are reused.
   installed(tag), load(tag), remove(tag) take the language and script (sa-Deva where none is given); installedAll()
   -> every pack kept; installedFor(tag) -> the user's choice, the system default, or the newest installed fit. */
(function (ME) {
  // pipeline 2: a pack may carry a language model; 3: a pack may be an outside model adapted, with its recipe; 4: its
  // segmenter may find lines as boxes (`kind` rtmdet-lines) and its recogniser read them with an attention decoder
  // (`decode.kind` parseq), in colour; 5: its segmenter's lines may be put in a codex's reading order (`order` xycut:
  // the Latin pack; a Manuscribe of version 4 would read them with the row finder made for pothis); 6: its recogniser
  // may take lines in colour as kraken does (`prepare.colour`: PP-OCRv6), or grey with ink low (`prepare.scale` pm1:
  // Rabus's CRNN), and read them in display order (`decode.bidi`: its output put in logical order, recogbidi.js); a
  // model's `fetch` may be a path from the pack's folder (a file several packs share on the site); and a codex's
  // columns may be read from the right (`order` xycut-rl: a script written right to left); `kinds` the segmenters,
  // decoders and orders this Manuscribe reads
  const CODE = { pipeline: [1, 2, 3, 4, 5, 6], spacer: [1], runtimes: ['onnxruntime-web-1.31.1'], kinds: { segmenter: ['manuscribe', 'rtmdet-lines'], decode: ['ctc', 'parseq'], order: ['rows', 'xycut', 'xycut-rl'] } };
  const SOURCE = 'https://drdhaval2785.github.io/manuscribe-models/';
  const PREFS = 'manuscribe.recognition';
  const PARTS = ['runtime', 'segmenter', 'recogniser', 'lm', 'spacer'];
  const REQUIRED = ['runtime', 'segmenter', 'recogniser'];
  // the runtimes this Manuscribe reads, file by file as npm publishes them: a runtime read from disk without its
  // runtime.json (ONNX Runtime Web's own dist folder) is known by these names and checked against these checksums
  const KNOWN_RUNTIMES = {
    'onnxruntime-web-1.31.1': { version: '1.31.1', licence: 'MIT', variants: {
      webgpu: { js: { file: 'ort.webgpu.bundle.min.mjs', sha256: 'c90275ffcd0e74e8929f527840ce9339399bfd45f11a74887e4b81a893907b70', bytes: 122491 },
        wasm: { file: 'ort-wasm-simd-threaded.asyncify.wasm', sha256: 'ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec', bytes: 28747738 } },
      wasm: { js: { file: 'ort.wasm.bundle.min.mjs', sha256: '51bd7168175767324ab0acfcfc4ca94a096a3826e3ebac9ccc4f195eb865f8dd', bytes: 77024 },
        wasm: { file: 'ort-wasm-simd-threaded.wasm', sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d', bytes: 14848852 } } } },
  };

  const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || '{}') || {}; } catch (e) { return {}; } };
  const savePrefs = (o) => { try { localStorage.setItem(PREFS, JSON.stringify(Object.assign(prefs(), o))); } catch (e) { /* kept for this visit only */ } };
  const source = () => prefs().source || SOURCE;
  const setSource = (url) => savePrefs({ source: url && url !== SOURCE ? url : undefined });
  const slash = (u) => (u.endsWith('/') ? u : u + '/');

  /* ---------- the database ---------- */
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('this browser keeps no databases')); return; }
      const r = indexedDB.open('manuscribe-recognition', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('files', { keyPath: 'key' }); r.result.createObjectStore('meta', { keyPath: 'id' }); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('the database did not open'));
    });
    dbp.catch(() => { dbp = null; });
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      const req = fn(s);
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('not stored (is the disk full?)'));
    });
  }
  /* The first pack of a tag keeps legacy names; subsequent packs get their own metadata id and file prefix. */
  const TAG0 = 'sa-Deva';
  const SCRIPT_TAGS = { 'deva-Deva': 'Deva', 'sa-Shrd': 'Shrd' };
  const tagOf = (m) => (m && (m.script === 'deva-Deva' || /^[a-z]{2,3}-[A-Z][a-z]{3}$/.test(m.script || '')) ? m.script : TAG0);

  // Extract script conversion fields from manifest with backward-compatible defaults
  const manifestScriptFields = (m) => ({
    recogniserInputScript: m.recogniserInputScript,
    recogniserOutputScript: m.recogniserOutputScript,
    lmTrainedScript: m.lmTrainedScript,
    spacerTrainedScript: m.spacerTrainedScript,
  });
  const legacyMetaId = (tag) => (!tag || tag === TAG0 ? 'installed' : 'installed:' + tag);
  const legacyPrefix = (tag) => (!tag || tag === TAG0 ? 'pack/' : 'pack:' + tag + '/');
  const packMetaId = (tag, pack) => 'installed:' + tag + ':' + encodeURIComponent(pack);
  const packPrefix = (tag, pack) => 'pack:' + tag + ':' + encodeURIComponent(pack) + '/';
  const recordPrefix = (rec) => rec.prefix || legacyPrefix(tagOf(rec.manifest));
  async function storageFor(tag, pack, old) {
    if (old) return { id: old.id, prefix: recordPrefix(old) };
    const sameTag = (await installedAll()).some((r) => tagOf(r.manifest) === tag);
    return sameTag
      ? { id: packMetaId(tag, pack), prefix: packPrefix(tag, pack) }
      : { id: legacyMetaId(tag), prefix: legacyPrefix(tag) };
  }
  const getFile = (key) => tx('files', 'readonly', (s) => s.get(key));

  /* ---------- checks ---------- */
  async function sha256(buf) {
    if (!(crypto && crypto.subtle)) throw new Error('this page cannot check files (no crypto.subtle: open Manuscribe from its website or from disk)');
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function usable(manifest) {
    if (!CODE.pipeline.includes(manifest.pipeline_version)) return 'made for pipeline version ' + manifest.pipeline_version + '; this Manuscribe reads ' + CODE.pipeline.join(', ') + ' (a newer Manuscribe reads it)';
    // (a pack without a spacer names no spacer version: an index entry does not say, so its manifest is asked)
    const spacer = manifest.models ? !!manifest.models.spacer : manifest.spacer_version != null;
    if (spacer && !CODE.spacer.includes(manifest.spacer_version)) return 'made for spacer version ' + manifest.spacer_version + '; this Manuscribe reads ' + CODE.spacer.join(', ');
    const rt = manifest.needs && manifest.needs.runtime;
    if (rt && !CODE.runtimes.includes(rt)) return 'needs ' + rt + ', which this Manuscribe does not know';
    // (an index entry names no kinds: its manifest is asked)
    const mods = manifest.models || {}, segKind = mods.segmenter && (mods.segmenter.kind || 'manuscribe');
    if (segKind && typeof mods.segmenter === 'object' && !CODE.kinds.segmenter.includes(segKind)) return 'finds lines with a segmenter of a kind this Manuscribe does not know (' + segKind + ')';
    const ord = mods.segmenter && typeof mods.segmenter === 'object' && mods.segmenter.order;
    if (ord && !CODE.kinds.order.includes(ord)) return 'puts lines in an order this Manuscribe does not know (' + ord + ')';
    const dec = mods.recogniser && mods.recogniser.decode && mods.recogniser.decode.kind;
    if (dec && !CODE.kinds.decode.includes(dec)) return 'reads lines with a decoder this Manuscribe does not know (' + dec + ')';
    return '';
  }

  // the files of a pack by part: {segmenter, recogniser, spacer, lm: [{name, sha256, bytes}]} (lm only where the pack
  // has one); the pipeline's parameters, which every step reads, and any file not named here go with the segmenter
  function packParts(m) {
    const files = Object.assign({}, m.files || {});
    const entry = (name, h) => ({ name, sha256: typeof h === 'string' ? h : h.sha256, bytes: typeof h === 'string' ? null : h.bytes, fetch: typeof h === 'string' ? null : (h.fetch || null) });
    const take = (name) => { const h = files[name]; delete files[name]; return h ? [entry(name, h)] : []; };
    // (`fetch`: where the model's file is fetched from, where it is not the site: an outside model's own address)
    const net = (k) => [{ name: m.models[k].file, sha256: m.models[k].sha256, bytes: m.models[k].bytes, fetch: m.models[k].fetch || null }];
    const out = {
      recogniser: net('recogniser').concat(take(m.models.recogniser.chars || 'recogniser_chars.json')),
      lm: ((m.lm && m.lm.components) || []).map((c) => ({ name: c.file, sha256: c.sha256, bytes: c.bytes, fetch: c.fetch || null })),
    };
    if (m.models.spacer) out.spacer = net('spacer').concat(take('spacer.json'));
    out.segmenter = net('segmenter').concat(Object.entries(files).map(([n, h]) => entry(n, h)));
    if (!out.lm.length) delete out.lm;
    return out;
  }

  // a pack's parts as items to keep: [{part, required, items: [{key, name, sha256, bytes, path, runtime}]}], `path`
  // within the pack's folder, or the runtime's where `runtime`
  function partItems(m, rtFiles, pre) {
    const parts = packParts(m), prefix = pre || packPrefix(tagOf(m), m.pack);
    return PARTS.filter((k) => k === 'runtime' || parts[k]).map((k) => ({
      part: k, required: REQUIRED.includes(k),
      items: k === 'runtime'
        ? ['js', 'wasm'].map((x) => ({ key: 'runtime/' + x, name: rtFiles[x].file, sha256: rtFiles[x].sha256, bytes: rtFiles[x].bytes, path: rtFiles[x].file, runtime: true }))
        : parts[k].map((f) => ({ key: prefix + f.name, name: f.name, sha256: f.sha256, bytes: f.bytes, path: f.name, fetch: f.fetch || null })),
    }));
  }

  function hasPart(rec, part) {
    if (!rec) return false;
    if (part === 'lm' && !(rec.manifest.lm && rec.manifest.lm.components)) return false;
    return rec.parts ? rec.parts.includes(part) : true;
  }
  // the parts of the pack kept: [{part, required, kept, bytes}], every part the pack has, kept or not
  function keptParts(rec) {
    if (!rec) return [];
    const sizes = rec.sizes || {};
    return partItems(rec.manifest, rec.runtime.files, recordPrefix(rec)).map((p) => ({ part: p.part, required: hasPart(rec, p.part),
      bytes: p.items.reduce((a, it) => a + (sizes[it.key] || it.bytes || 0), 0) }));
  }

  // the fixed length of a pack's spacer, or null where it takes any length (its manifest's input shape)
  const spacerLength = (m) => { const L = m.models.spacer.input && m.models.spacer.input.shape[1]; return typeof L === 'number' ? L : null; };

  async function variant() {
    try { if (navigator.gpu && await navigator.gpu.requestAdapter()) return 'webgpu'; } catch (e) { /* none */ }
    return 'wasm';
  }

  /* ---------- fetching ---------- */
  async function fetchJson(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(url + ': ' + r.status);
    return r.json();
  }
  // -> ArrayBuffer, with progress as bytes arrive
  async function fetchBytes(url, onBytes) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(url + ': ' + r.status);
    if (!r.body || !r.body.getReader) { const b = await r.arrayBuffer(); onBytes(b.byteLength); return b; }
    const reader = r.body.getReader(), parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); n += value.length; onBytes(value.length);
    }
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out.buffer;
  }

  async function contribution(url) {
    url = slash(url || source());
    let c;
    try { c = await fetchJson(url + 'contribute.json'); } catch (err) {
      const kept = prefs().contribute;
      if (kept && kept.from === url) return kept;
      throw err;
    }
    if (c.schema !== 1 || !c.inbox || !c.key || !c.key.spki || !c.key.id) throw new Error('this site\'s contribute.json is of a kind this Manuscribe does not read');
    savePrefs({ contribute: Object.assign({ from: url }, c) });
    return c;
  }

  async function catalogue(url) {
    url = slash(url || source());
    const idx = await fetchJson(url + 'index.json');
    if (idx.schema !== 1) throw new Error('this site\'s index is of a kind this Manuscribe does not read (schema ' + idx.schema + ')');
    for (const p of idx.packs || []) p.problem = usable(p);
    return idx;
  }

  /* ---------- planning ---------- */
  // the checksums kept in this browser: {key: sha256} (a record kept before they were noted: none, so all is fetched)
  const keptSums = (rec) => (rec && rec.sums) || {};
  // every checksum kept by any pack -> the key it is kept under (a file another pack has is copied, not fetched)
  async function keptAnywhere() {
    const at = new Map();
    for (const r of await installedAll()) for (const [k, h] of Object.entries(keptSums(r))) if (!at.has(h)) at.set(h, k);
    return at;
  }

  async function plan(url, packId, idx) {
    url = slash(url || source());
    idx = idx || await catalogue(url);
    const entry = (idx.packs || []).find((p) => p.id === (packId || idx.latest));
    if (!entry) throw new Error('the site has no pack ' + (packId || idx.latest));
    const base = new URL(entry.manifest, url).href.replace(/[^/]*$/, '');
    const manifest = await fetchJson(base + 'manifest.json');
    const problem = usable(manifest);
    const rtId = (manifest.needs && manifest.needs.runtime) || CODE.runtimes[0];
    const rt = idx.runtimes && idx.runtimes[rtId];
    if (!rt) return { pack: manifest.pack, entry, manifest, problem: problem || 'needs the runtime ' + rtId + ', which the site does not have', parts: [] };
    const v = await variant(), vname = rt.variants[v] ? v : 'wasm';
    const rtBase = new URL(slash(rt.path), url).href;
    const tag = tagOf(manifest), old = await installedPack(tag, manifest.pack), stored = await storageFor(tag, manifest.pack, old);
    const sums = keptSums(old), anywhere = await keptAnywhere();
    const parts = partItems(manifest, rt.variants[vname], stored.prefix).map((p) => {
      // (a `fetch` is an outside model's own address, or a path from the pack's folder to a file packs share)
      p.items.forEach((it) => { it.url = it.fetch ? new URL(it.fetch, base).href : (it.runtime ? rtBase : base) + it.path; });
      const bytes = p.items.reduce((a, it) => a + (it.bytes || 0), 0);
      const toFetch = p.items.filter((it) => sums[it.key] !== it.sha256 && !anywhere.has(it.sha256)).reduce((a, it) => a + (it.bytes || 0), 0);
      return Object.assign(p, { bytes, toFetch, kept: p.items.every((it) => sums[it.key] === it.sha256) });
    });
    return { pack: manifest.pack, entry, manifest, problem, source: url, runtime: { id: rtId, version: rt.version, licence: rt.licence, variant: vname, files: rt.variants[vname] }, parts };
  }

  /* ---------- keeping ---------- */
  // items: [{key, name, sha256, bytes, get: async (onBytes) -> ArrayBuffer}]: all new files are fetched and checked
  // before being stored; a failed check leaves every installed pack untouched
  async function keep(items, record, onProgress) {
    const tag = tagOf(record.manifest);
    const all = await installedAll(), old = all.find((r) => tagOf(r.manifest) === tag && r.pack === record.pack);
    const stored = await storageFor(tag, record.pack, old), sums = keptSums(old), sizes = (old && old.sizes) || {};
    const others = all.filter((r) => !old || r.id !== old.id);
    const anywhere = new Map();
    for (const r of others) for (const [k, h] of Object.entries(keptSums(r))) if (!anywhere.has(h)) anywhere.set(h, k);
    const fresh = items.filter((it) => sums[it.key] !== it.sha256);
    // a file another pack keeps with the same checksum is copied from it (the runtime is shared, under one key)
    const fetched = fresh.filter((it) => !anywhere.has(it.sha256));
    const total = fetched.reduce((a, it) => a + (it.bytes || 0), 0);
    let got = 0;
    const say = (name) => onProgress && onProgress({ name, got, total });
    const bufs = [];
    for (const it of fresh) {
      say(it.name);
      const from = anywhere.get(it.sha256);
      const b = from ? (await getFile(from)).data : await it.get((n) => { got += n; say(it.name); });
      if (!from && !it.bytes) got += b.byteLength;
      const h = await sha256(b);
      if (h !== it.sha256) throw new Error(it.name + ' is not the file its manifest names (its checksum differs): not kept');
      bufs.push(b);
    }
    const keys = new Set(items.map((it) => it.key));
    // the files this pack named and names no more, unless another pack keeps them (the runtime)
    const used = new Set(others.flatMap((r) => r.keys || []));
    const drop = old ? (old.keys || []).filter((k) => !keys.has(k) && !used.has(k)) : [];
    await tx('files', 'readwrite', (s) => {
      drop.forEach((k) => s.delete(k));
      fresh.forEach((it, k) => s.put({ key: it.key, sha256: it.sha256, bytes: bufs[k].byteLength, data: bufs[k] }));
    });
    record.keys = items.map((it) => it.key);
    record.sums = {};
    record.sizes = {};
    items.forEach((it) => {
      const k = fresh.indexOf(it);
      record.sums[it.key] = it.sha256;
      record.sizes[it.key] = k >= 0 ? bufs[k].byteLength : (sizes[it.key] || it.bytes || 0);
    });
    record.bytes = Object.values(record.sizes).reduce((a, b) => a + b, 0);
    record.fetched = bufs.filter((b, k) => !anywhere.has(fresh[k].sha256)).reduce((a, b) => a + b.byteLength, 0);
    record.date = new Date().toISOString();
    record.script = tag;
    record.prefix = stored.prefix;
    await tx('meta', 'readwrite', (s) => s.put(Object.assign({ id: stored.id }, record)));
    return record;
  }

  async function install(url, packId, onProgress, want) {
    const pl = await plan(url, packId);
    if (pl.problem) throw new Error('pack ' + pl.pack + ' is ' + pl.problem);
    const chosen = pl.parts.filter((p) => p.required || !want || want.includes(p.part));
    const items = chosen.flatMap((p) => p.items).map((it) => Object.assign({}, it, { get: (on) => fetchBytes(it.url, on) }));
    const rt = pl.runtime;
    return keep(items, { pack: pl.pack, manifest: pl.manifest, runtime: { id: rt.id, version: rt.version, licence: rt.licence, variant: rt.variant, files: rt.files }, source: pl.source, parts: chosen.map((p) => p.part) }, onProgress);
  }

  // opts.verify: every file chosen is checked against the manifest, kept here already or not (files chosen one by one)
  async function installFiles(list, onProgress, opts) {
    const files = Array.from(list);
    const rel = (f) => f.webkitRelativePath || f.name;
    const dir = (p) => p.replace(/[^/]*$/, '');
    const json = async (f) => JSON.parse(await f.text());
    // the newest usable pack among the manifests chosen, of the language and script chosen in Settings (opts.tag, else
    // prefs().want, else sa-Deva): of that tag, else of its script, else of any; and a runtime
    const wantTag = (opts && opts.tag) || (/^[a-z]{2,3}-[A-Z][a-z]{3}$/.test(prefs().want || '') ? prefs().want : TAG0);
    const rank = (m) => (tagOf(m) === wantTag ? 2 : tagOf(m).split('-')[1] === wantTag.split('-')[1] ? 1 : 0);
    let best = null;
    for (const f of files.filter((x) => rel(x).endsWith('manifest.json'))) {
      const m = await json(f).catch(() => null);
      if (m && m.pack && m.models && !usable(m) && (!best || rank(m) > rank(best.m) || (rank(m) === rank(best.m) && String(m.created) > String(best.m.created)))) best = { m, dir: dir(rel(f)) };
    }
    /* Files chosen one by one may leave out the manifest where they belong to the pack installed: then its manifest is
       theirs. Every file is checked against the manifest's checksum (keep), so that the parts of two packs, made to
       go together (the recogniser's letters, the language model's, the pipeline's settings), are never mixed. */
    if (!best) { const inst = await installed(); if (inst && inst.manifest && !usable(inst.manifest)) best = { m: inst.manifest, dir: '' }; }
    const tag = best ? tagOf(best.m) : TAG0;
    if (!best) throw new Error('no usable pack among these files: choose the site\'s folder, or a pack\'s files (with its manifest.json) and a runtime\'s (with its runtime.json)');
    const rtId = (best.m.needs && best.m.needs.runtime) || CODE.runtimes[0];
    const at = (path) => files.find((f) => rel(f) === path) || files.find((f) => f.name === path.split('/').pop());
    // the runtime, which is kept apart from the packs (the site's runtime/ folder, or ONNX Runtime Web's own dist
    // folder): its runtime.json among the files, else the site's index.json among them, else its files by name,
    // checked against the checksums this Manuscribe knows; else the runtime kept in this browser
    let rt = null;
    for (const f of files.filter((x) => rel(x).endsWith('runtime.json'))) {
      const r = await json(f).catch(() => null);
      if (r && r.id === rtId) rt = { version: r.version, licence: r.licence, variants: r.variants, dir: dir(rel(f)) };
    }
    for (const f of rt ? [] : files.filter((x) => rel(x).endsWith('index.json'))) {
      const idx = await json(f).catch(() => null), r = idx && idx.runtimes && idx.runtimes[rtId];
      if (r) rt = { version: r.version, licence: r.licence, variants: r.variants, dir: dir(rel(f)) + slash(r.path) };
    }
    if (!rt && KNOWN_RUNTIMES[rtId]) rt = Object.assign({ dir: '' }, KNOWN_RUNTIMES[rtId]);
    const v = await variant();
    let want = rt && (rt.variants[v] && at(rt.dir + rt.variants[v].wasm.file) ? v : rt.variants.wasm && at(rt.dir + rt.variants.wasm.wasm.file) ? 'wasm' : null);
    let runtime = want ? { id: rtId, version: rt.version, licence: rt.licence, variant: want, files: rt.variants[want] } : null;
    const old = await installedPack(tag, best.m.pack), stored = await storageFor(tag, best.m.pack, old);
    // not among the files, but kept here (by this pack or another): nothing to read
    const withRt = (await installedAll()).find((r) => r.runtime && r.runtime.id === rtId && r.sums
        && r.sums['runtime/js'] === r.runtime.files.js.sha256 && r.sums['runtime/wasm'] === r.runtime.files.wasm.sha256);
    if (!runtime && withRt) {
      runtime = withRt.runtime;
      want = withRt.runtime.variant;
    }
    if (!runtime) {
      const name = KNOWN_RUNTIMES[rtId] ? 'ONNX Runtime Web ' + KNOWN_RUNTIMES[rtId].version : rtId;
      throw Object.assign(new Error('pack ' + best.m.pack + ' needs ' + name + ', which is neither among these files nor in this browser: choose its folder as well (runtime/' + rtId + ' in the site’s folder, or the dist folder of ONNX Runtime Web)'), { code: 'runtime' });
    }
    const sums = Object.assign({}, keptSums(withRt), keptSums(old));
    const parts = partItems(best.m, runtime.files, stored.prefix);
    const rtDir = rt ? rt.dir : '';
    // (a file the site keeps once for several packs, or another pack's segmenter: where its `fetch` points from the
    // pack's folder, among the files chosen)
    const from = (d, f) => decodeURIComponent(new URL(f, 'http://site/' + d).pathname.slice(1));
    parts.forEach((p) => p.items.forEach((it) => { it.file = (it.fetch && !/:\/\//.test(it.fetch) && at(from(best.dir, it.fetch))) || at((it.runtime ? rtDir : best.dir) + it.path); }));
    const here = (it) => it.file || sums[it.key] === it.sha256;
    const missing = parts.filter((p) => p.required).flatMap((p) => p.items).filter((it) => !here(it)).map((it) => it.name);
    if (missing.length) throw new Error('missing: ' + missing.join(', '));
    const chosen = parts.filter((p) => p.required || p.items.every(here));
    const items = chosen.flatMap((p) => p.items);
    if (opts && opts.verify) {
      for (const it of items.filter((x) => x.file)) {
        if (await sha256(await it.file.arrayBuffer()) !== it.sha256) throw new Error(it.file.name + ' is not the file the manifest of ' + best.m.pack + ' names (its checksum differs): nothing was installed. The parts of two packs are not mixed');
      }
    }
    items.forEach((it) => { it.get = async (on) => { const b = await it.file.arrayBuffer(); on(b.byteLength); return b; }; });
    return keep(items, { pack: best.m.pack, manifest: best.m, runtime, source: 'files', parts: chosen.map((p) => p.part) }, onProgress);
  }

  async function installedAll() {
    try { return (await tx('meta', 'readonly', (s) => s.getAll())) || []; } catch (e) { return []; }
  }
  async function installedPack(tag, packId) {
    return (await installedAll()).find((r) => tagOf(r.manifest) === tag && r.pack === packId) || null;
  }
  function selectedInstalled(all, tag) {
    const t = tag || TAG0, script = t.split('-')[1], p = prefs();
    const choices = p.packChoices && typeof p.packChoices === 'object' ? p.packChoices : {};
    const defaults = p.packDefaults && typeof p.packDefaults === 'object' ? p.packDefaults : {};
    const sameScript = all.filter((r) => tagOf(r.manifest).split('-')[1] === script);
    for (const id of [choices[t], defaults[t]]) {
      const chosen = id && sameScript.find((r) => r.pack === id);
      if (chosen) return chosen;
    }
    const exact = sameScript.filter((r) => tagOf(r.manifest) === t);
    const scriptWide = sameScript.filter((r) => SCRIPT_TAGS[tagOf(r.manifest)] === script);
    const candidates = exact.length ? exact : scriptWide.length ? scriptWide : sameScript;
    return candidates.sort((a, b) => String((a.manifest && a.manifest.created) || a.date || '').localeCompare(String((b.manifest && b.manifest.created) || b.date || ''))).pop() || null;
  }
  async function installed(tag) {
    return selectedInstalled(await installedAll(), tag || TAG0);
  }
  // the pack for a language and script: its own, else one of the same script (a Hindi manuscript in Devanagari read
  // with the Sanskrit pack); the selected pack is used when it is installed, else the newest relevant one
  async function installedFor(tag) {
    return selectedInstalled(await installedAll(), tag || TAG0);
  }

  // forget the pack of that language and script; its files, but those another pack keeps (the runtime); every pack
  // where `tag` is '*'
  async function remove(tag, packId) {
    if (tag === '*') {
      await tx('files', 'readwrite', (s) => s.clear());
      await tx('meta', 'readwrite', (s) => s.clear());
      return null;
    }
    const m = packId ? await installedPack(tag, packId) : await installedFor(tag || TAG0);
    if (!m) return null;
    const used = new Set((await installedAll()).filter((r) => r.id !== m.id).flatMap((r) => r.keys || []));
    await tx('files', 'readwrite', (s) => { (m.keys || []).filter((k) => !used.has(k)).forEach((k) => s.delete(k)); });
    await tx('meta', 'readwrite', (s) => s.delete(m.id));
    return m;
  }

  // tag: the manuscript's language and script (its pack, else one of the same script); none: the Sanskrit pack
  async function load(tag) {
    const m = tag ? await installedFor(tag) : await installed();
    if (!m) throw new Error('no recognition pack in this browser' + (tag ? ' for ' + tag : '') + ': Settings › Recognition fetches one');
    const pre = recordPrefix(m);
    const get = async (key) => { const f = await getFile(key); if (!f) throw new Error('the recognition pack is incomplete (' + key + ' is missing): fetch it again'); return f.data; };
    const text = async (key) => new TextDecoder().decode(await get(key));
    const man = m.manifest, models = {}, spacer = hasPart(m, 'spacer') && !!man.models.spacer;
    for (const k of ['segmenter', 'recogniser'].concat(spacer ? ['spacer'] : [])) models[k] = await get(pre + man.models[k].file);
    // the language model's files, still compressed: the worker decompresses and reads them (RecogLM)
    const lm = hasPart(m, 'lm') && prefs().lm !== false ? await Promise.all(man.lm.components.map(async (c) => ({ name: c.name, weight: c.weight, data: await get(pre + c.file) }))) : null;
    const rec = man.models.recogniser, seg = man.models.segmenter;
    const sf = manifestScriptFields(man);
    return {
      lm, spacer, tag: tagOf(man),
      ortJs: await text('runtime/js'), wasm: await get('runtime/wasm'), gpu: m.runtime.variant === 'webgpu' && useGpu(),
      models, P: JSON.parse(await text(pre + 'pipeline.json')), chars: JSON.parse(await text(pre + (rec.chars || 'recogniser_chars.json'))),
      S: spacer ? JSON.parse(await text(pre + 'spacer.json')) : null, threshold: spacer ? man.models.spacer.threshold : null, manifest: man, spacerLength: spacer ? spacerLength(man) : null,
      recipe: rec.prepare || null, how: rec.decode || null,
      seg: (seg.kind && seg.kind !== 'manuscribe') || (seg.order && seg.order !== 'rows') ? { kind: seg.kind || 'manuscribe', prepare: seg.prepare || null, order: seg.order || null } : null,
      // Script conversion fields for multi-language support; default to same script (backward compatible)
      recogniserInputScript: sf.recogniserInputScript,
      recogniserOutputScript: sf.recogniserOutputScript,
      lmTrainedScript: sf.lmTrainedScript,
      spacerTrainedScript: sf.spacerTrainedScript,
  }

  /* Safari's engine (Safari on a Mac, and every browser on an iPhone or iPad) does not give back the memory a worker's
     WebGPU device held, even when the worker is closed: 1.2-1.4 GB that stays until the page is closed, and Safari
     reloads a page that grows so (measured 29 November 2026). There the models run on WebAssembly unless WebGPU is
     chosen in Settings (prefs.backend 'webgpu'), about twice as slow (9 s a side against 4.5) but given back. */
  const webkit = () => {
    const ua = navigator.userAgent || '';
    if (/iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return true;
    return /AppleWebKit/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/.test(ua);
  };
  const useGpu = () => { const b = prefs().backend; return b === 'webgpu' || (b !== 'wasm' && !webkit()); };

  ME.RecogPack = { CODE, SOURCE, PARTS, REQUIRED, TAG0, tagOf, webkit, useGpu, source, setSource, prefs, savePrefs, catalogue, contribution, variant, plan, install, installFiles, installed, installedAll, installedFor, hasPart, keptParts, load, remove, usable, sha256, spacerLength };
})(window.ME);
