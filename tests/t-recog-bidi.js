// Lines read in display order, as kraken's models read them (left to right as a line lies on the page), put into the
// order they are read in (recogbidi.js, a port of kraken's own Unicode bidirectional algorithm): tests/bidi-cases.json
// holds lines written as kraken's get_display reorders them (made in manuscript_ocr with kraken 7.2: Arabic with both
// kinds of digits, brackets, marks, separators and terminators, Hebrew with points and with Latin, Syriac, trailing
// spaces, and random lines of PP-OCRv6's own letters), and the classes of just the characters they use, as a pack
// carries those of its own (msocr.adapt.bidi_data). Then RecogRead.decode of such a model (`decode.bidi`), each letter's
// probability going with it; and a codex written right to left (`order` xycut-rl): its right-hand column read first,
// each row still cut from left to right.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { checks, ROOT } = require('./h');

const T = checks('lines read right to left');
const ctx = { window: { ME: {} }, Math, Uint8Array, Int32Array, Float32Array, Float64Array, Array, Map, Set, Infinity, Number, Object, String };
vm.createContext(ctx);
for (const f of ['recogimage.js', 'recogvector.js', 'recogrows.js', 'recogcols.js', 'recogbidi.js', 'recogread.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'js', f), 'utf8'), ctx, { filename: f });
const { RecogBidi: B, RecogRead: RD, RecogCols: RC } = ctx.window.ME;
const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'bidi-cases.json'), 'utf8'));
const cps = (s) => Array.from(s, (c) => c.codePointAt(0));

// kraken's reordering, case by case
const wrong = D.cases.filter(([s, want]) => String.fromCodePoint(...B.display(cps(s), D.bidi).cps) !== want);
T.check('each of ' + D.cases.length + ' lines reordered as kraken reorders it (Unicode ' + D.ucd + '; ' + D.cases.filter(([s, w]) => s !== w).length + ' of them changed by it)', !wrong.length, wrong.slice(0, 3));
const latin = 'abc (def) 12';
T.check('a line with nothing written right to left is left as it is', String.fromCodePoint(...B.display(cps(latin), D.bidi).cps) === latin);

// the decoder: a line read in display order comes out in logical order, each letter's probability with it (a line
// without brackets, which L4 would mirror)
const line = 'سنة 1234 هجرية';
const shown = String.fromCodePoint(...B.display(cps(line), D.bidi).cps);   // as it lies on the page, left to right
const chars = Array.from(new Set(Array.from(shown)));
const n = Array.from(shown).length, C = chars.length + 1, logits = new Float32Array(2 * n * C);
// two columns a letter: its class, then the blank; the letters' probabilities differ one from the next
Array.from(shown).forEach((ch, t) => { logits[2 * t * C + chars.indexOf(ch) + 1] = 2 + (t % 5); logits[(2 * t + 1) * C] = 9; });
const plain = RD.decode(logits, 2 * n, C, chars, { kind: 'ctc', blank: 0 });
const r = RD.decode(logits, 2 * n, C, chars, { kind: 'ctc', blank: 0, normal: 'NFD', bidi: D.bidi });
const pairs = (x) => Array.from(x.text).map((ch, i) => ch + x.letters[i] + x.pcts.slice(2 * i, 2 * i + 2)).sort().join('|');
T.check('a model reading in display order (decode.bidi): its line in the order it is read in, each letter with its own probability',
  plain.text === shown && shown !== line && r.text === line && pairs(r) === pairs(plain) && Math.abs(r.conf - plain.conf) < 1e-9,
  { plain: plain.text, got: r.text, want: line, letters: [plain.letters, r.letters] });

// a codex written right to left: two columns, the right one read first; each row from left to right
const piece = (x0, x1, y) => ({ baseline: [[x0, y], [x1, y]], boundary: [[x0, y - 12], [x1, y - 12], [x1, y + 4], [x0, y + 4]] });
const pieces = [];
for (let k = 0; k < 6; k++) { pieces.push(piece(40, 300, 40 + 30 * k)); pieces.push(piece(380, 640, 40 + 30 * k)); }
const W = 700, H = 260, g = new Uint8Array(W * H).fill(255);
const ltr = RC.pieceRows(pieces, g, W, H, false), rtl = RC.pieceRows(pieces, g, W, H, true);
T.check('a codex written left to right reads its left column first; one written right to left (order xycut-rl), its right column first, each row still running left to right',
  ltr.length === 12 && rtl.length === 12 && ltr[0].baseline[0][0] === 40 && ltr[6].baseline[0][0] === 380 && rtl[0].baseline[0][0] === 380 && rtl[6].baseline[0][0] === 40
  && rtl.every((x) => x.baseline[0][0] < x.baseline[x.baseline.length - 1][0]), { ltr: ltr.map((x) => x.baseline[0][0]).join(), rtl: rtl.map((x) => x.baseline[0][0]).join() });
T.done();
