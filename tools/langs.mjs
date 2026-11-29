// Writes the tables of app/js/langs.js: every language (ISO 639) and script (ISO 15924) that CLDR names in English,
// with the names, so that every browser shows the same names whatever its own CLDR. Run it with a recent Node (its
// full ICU holds CLDR) when Unicode or CLDR adds languages or scripts, then `node tools/precache.mjs`.
//   node tools/langs.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'app/js/langs.js');
const A = 'abcdefghijklmnopqrstuvwxyz';

const dl = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const ds = new Intl.DisplayNames(['en'], { type: 'script', fallback: 'none' });

// languages: every code of two or three letters CLDR names, in its canonical form only (not iw for he, nor eng for en)
const SKIP = new Set(['und', 'mul', 'zxx', 'mis', 'root', 'bh']);
const codes = [];
for (const a of A) for (const b of A) codes.push(a + b);
for (const a of A) for (const b of A) for (const c of A) codes.push(a + b + c);
const langs = [];
for (const c of codes) {
  if (SKIP.has(c)) continue;
  let n;
  try { n = dl.of(c); if (Intl.getCanonicalLocales(c)[0] !== c) continue; } catch (e) { continue; }
  if (n && n !== c) langs.push([c, n]);
}
// languages of manuscripts CLDR does not name
const EXTRA = {
  pra: 'Prakrit', pka: 'Ardhamāgadhī Prakrit', pmh: 'Māhārāṣṭrī Prakrit', psu: 'Śaurasenī Prakrit', oty: 'Old Tamil',
  omr: 'Old Marathi', hbo: 'Ancient Hebrew', xcl: 'Classical Armenian', oge: 'Old Georgian', ojp: 'Old Japanese',
  okm: 'Middle Korean', ltc: 'Late Middle Chinese', tw: 'Twi',
};
for (const [c, n] of Object.entries(EXTRA)) { const i = langs.findIndex((x) => x[0] === c); if (i >= 0) langs[i][1] = n; else langs.push([c, n]); }
// a name two codes share is told apart by its code
const count = {};
for (const [, n] of langs) count[n] = (count[n] || 0) + 1;
for (const x of langs) if (count[x[1]] > 1) x[1] += ' (' + x[0] + ')';
langs.sort((a, b) => a[1].localeCompare(b[1], 'en'));

// scripts: every code CLDR names, and those of Unicode that FontLib knows (Thai, Cham, Modi, Newa… are named by their
// code), but not the special codes (Zyyy, Zinh, Zxxx, Zzzz, Qaaa–Qabx)
const scripts = new Map();
for (const a of A.toUpperCase()) for (const b of A) for (const c of A) for (const d of A) {
  const s = a + b + c + d;
  if (/^[ZQ]/.test(s)) continue;
  let n;
  try { n = ds.of(s); } catch (e) { continue; }
  if (n && n !== s) scripts.set(s, n);
}
const fontlib = fs.readFileSync(path.join(ROOT, 'app/js/fontlib.js'), 'utf8');
const known = fontlib.match(/FL\.SCRIPTS = S\(`([\s\S]*?)`\)/)[1].trim().split(/\s+/).map((x) => x.split(':')[0]);
for (const s of known) if (!scripts.has(s)) scripts.set(s, s);
const NAMES = { Latn: 'Latin', Jpan: 'Japanese', Hans: 'Chinese, simplified', Hant: 'Chinese, traditional', Kore: 'Korean', Hrkt: 'Japanese syllabaries', Newa: 'Newa (Prachalit)', Modi: 'Modi' };
for (const [s, n] of Object.entries(NAMES)) scripts.set(s, n);
const sc = [...scripts].sort((a, b) => a[1].localeCompare(b[1], 'en'));

const enc = (list) => list.map(([c, n]) => c + ':' + n.replace(/\|/g, '/').replace(/'/g, '’')).join('|');
const block = '  // DATA: written by tools/langs.mjs (CLDR ' + process.versions.cldr + ', ' + langs.length + ' languages, ' + sc.length + ' scripts)\n'
  + "  const L = '" + enc(langs) + "';\n"
  + "  const S = '" + enc(sc) + "';\n"
  + '  // END DATA\n';
const src = fs.readFileSync(FILE, 'utf8');
const out = src.replace(/  \/\/ DATA:[\s\S]*?  \/\/ END DATA\n/, block);
if (out === src) console.log('unchanged'); else { fs.writeFileSync(FILE, out); console.log('written: ' + langs.length + ' languages, ' + sc.length + ' scripts'); }
