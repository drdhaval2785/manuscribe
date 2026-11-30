'use strict';
/* Recognition in the browser: a line read in display order (left to right as it lies on the page, as kraken's models
   read it) put into the order it is read in, by the Unicode bidirectional algorithm (UAX #9, Unicode 17.0.0), as
   kraken's rpred does by default (its bidi_reordering): an Arabic, Hebrew or Syriac line comes out right to left, the
   numbers in it left to right. A literal port of kraken's own kraken/lib/bidi (Benjamin Kiessling, Apache-2.0), the
   reference msocr/reference.py's decode calls; rules P1 and L3 are not implemented there either.

   The characters' bidirectional classes, paired brackets and mirror images are not Unicode's whole table: a pack
   gives those of its own characters (the manifest's decode.bidi, written by msocr/adapt.py from kraken's tables), and
   a recogniser writes nothing else. A character it does not name is of class L, as kraken takes an unlisted one.

   display(cps, data, baseDir)          cps: the line's code points; data: {classes: {cp: class}, brackets: {cp:
                                        [pair, 'o' | 'c']}, mirrored: {cp: cp}} -> {cps, order}: the code points
                                        reordered, mirrored where they fall in a right-to-left run (L4), and the index
                                        in cps of each; isolate formatting characters dropped. baseDir 'L' or 'R', or
                                        the first strong character's (P2, P3)
   reorder(r, data)                     a decoded line {text, conf, letters, pcts} reordered, each letter's digits
                                        going with it */
(window.ME.recogModule = window.ME.recogModule || function (f) { (window.ME.recogSources = window.ME.recogSources || []).push(f); f(window.ME); })(function (ME) {
  const MAX_DEPTH = 125, MAX_PAIRING_DEPTH = 63;
  const ISOLATE_INITIATORS = new Set(['LRI', 'RLI', 'FSI']);
  const ISOLATES = new Set(['LRI', 'RLI', 'FSI', 'PDI']);
  const EXPLICIT_EMBEDDINGS = new Set(['RLE', 'LRE', 'RLO', 'LRO']);
  const NI = new Set(['B', 'S', 'WS', 'ON', 'LRI', 'RLI', 'FSI', 'PDI']);
  const CANON_BRACKETS = { 0x3008: 0x2329, 0x3009: 0x232A };
  const canon = (cp) => (CANON_BRACKETS[cp] !== undefined ? CANON_BRACKETS[cp] : cp);
  const direction = (level) => (level % 2 ? 'R' : 'L');

  // P2, P3: the level of the first strong character in types[start, end), skipping isolates; 0 where there is none
  function firstStrongLevel(types, start, end) {
    let depth = 0;
    for (let i = start; i < end; i++) {
      const t = types[i];
      if (ISOLATE_INITIATORS.has(t)) depth++;
      else if (t === 'PDI') { if (depth > 0) depth--; }
      else if (depth === 0) {
        if (t === 'L') return 0;
        if (t === 'R' || t === 'AL') return 1;
      }
    }
    return 0;
  }

  // BD9: each isolate initiator's PDI (null where it has none), and the PDIs matched
  function matchIsolates(types) {
    const matching = new Map(), matched = new Set(), stack = [];
    types.forEach((t, i) => {
      if (ISOLATE_INITIATORS.has(t)) stack.push(i);
      else if (t === 'PDI' && stack.length) { const o = stack.pop(); matching.set(o, i); matched.add(i); }
    });
    for (const o of stack) matching.set(o, null);
    return { matching, matched };
  }

  // X1-X9: the explicit levels, null for what X9 removes; overrides written into wtypes
  function explicitLevels(types, wtypes, matching, para) {
    const levels = types.map(() => para);
    const stack = [[para, 'N', false]];
    let overflowIsolates = 0, overflowEmbeddings = 0, validIsolates = 0;
    types.forEach((t, i) => {
      const top = stack[stack.length - 1];
      if (EXPLICIT_EMBEDDINGS.has(t)) {
        levels[i] = null;
        const nl = t[0] === 'R' ? (top[0] + 1) | 1 : (top[0] + 2) & ~1;
        if (nl <= MAX_DEPTH && !overflowIsolates && !overflowEmbeddings) stack.push([nl, t === 'RLO' ? 'R' : t === 'LRO' ? 'L' : 'N', false]);
        else if (!overflowIsolates) overflowEmbeddings++;
      } else if (ISOLATE_INITIATORS.has(t)) {
        const [level, override] = top;
        levels[i] = level;
        if (override !== 'N') wtypes[i] = override;
        let rtl;
        if (t === 'FSI') { const pdi = matching.get(i); rtl = firstStrongLevel(types, i + 1, pdi !== null ? pdi : types.length) === 1; }
        else rtl = t === 'RLI';
        const nl = rtl ? (level + 1) | 1 : (level + 2) & ~1;
        if (nl <= MAX_DEPTH && !overflowIsolates && !overflowEmbeddings) { validIsolates++; stack.push([nl, 'N', true]); }
        else overflowIsolates++;
      } else if (t === 'PDI') {
        if (overflowIsolates) overflowIsolates--;
        else if (validIsolates) {
          overflowEmbeddings = 0;
          while (!stack[stack.length - 1][2]) stack.pop();
          stack.pop();
          validIsolates--;
        }
        const [level, override] = stack[stack.length - 1];
        levels[i] = level;
        if (override !== 'N') wtypes[i] = override;
      } else if (t === 'PDF') {
        levels[i] = null;
        if (!overflowIsolates) {
          if (overflowEmbeddings) overflowEmbeddings--;
          else if (!stack[stack.length - 1][2] && stack.length > 1) stack.pop();
        }
      } else if (t === 'B') levels[i] = para;
      else if (t === 'BN') levels[i] = null;
      else {
        const [level, override] = top;
        levels[i] = level;
        if (override !== 'N') wtypes[i] = override;
      }
    });
    return levels;
  }

  // X10, BD13: the isolating run sequences, [{seq, sos, eos}]
  function runSequences(types, levels, keep, matching, matched, para) {
    if (!keep.length) return [];
    const runs = [], runOf = new Map();
    for (const pos of keep) {
      if (runs.length && levels[pos] === levels[runs[runs.length - 1][runs[runs.length - 1].length - 1]]) runs[runs.length - 1].push(pos);
      else runs.push([pos]);
      runOf.set(pos, runs.length - 1);
    }
    const keepIndex = new Map(keep.map((pos, k) => [pos, k]));
    const out = [];
    for (const run of runs) {
      if (types[run[0]] === 'PDI' && matched.has(run[0])) continue;
      const seq = run.slice();
      while (ISOLATE_INITIATORS.has(types[seq[seq.length - 1]]) && matching.get(seq[seq.length - 1]) !== null) seq.push(...runs[runOf.get(matching.get(seq[seq.length - 1]))]);
      const first = seq[0], last = seq[seq.length - 1];
      let k = keepIndex.get(first);
      const prev = k > 0 ? levels[keep[k - 1]] : para;
      const sos = direction(Math.max(levels[first], prev));
      let next;
      if (ISOLATE_INITIATORS.has(types[last]) && matching.get(last) === null) next = para;
      else { k = keepIndex.get(last); next = k + 1 < keep.length ? levels[keep[k + 1]] : para; }
      out.push({ seq, sos, eos: direction(Math.max(levels[last], next)) });
    }
    return out;
  }

  // W1-W7
  function resolveWeak(seq, sos, eos, w) {
    let prev = sos;
    for (const p of seq) { if (w[p] === 'NSM') w[p] = ISOLATES.has(prev) ? 'ON' : prev; prev = w[p]; }
    let strong = sos;
    for (const p of seq) { if (w[p] === 'EN' && strong === 'AL') w[p] = 'AN'; if (w[p] === 'L' || w[p] === 'R' || w[p] === 'AL') strong = w[p]; }
    for (const p of seq) if (w[p] === 'AL') w[p] = 'R';
    for (let k = 1; k < seq.length - 1; k++) {
      const t = w[seq[k]], a = w[seq[k - 1]], b = w[seq[k + 1]];
      if (t === 'ES' && a === 'EN' && b === 'EN') w[seq[k]] = 'EN';
      else if (t === 'CS' && a === b && (a === 'EN' || a === 'AN')) w[seq[k]] = a;
    }
    let k = 0;
    while (k < seq.length) {
      if (w[seq[k]] === 'ET') {
        let j = k;
        while (j < seq.length && w[seq[j]] === 'ET') j++;
        const before = k > 0 ? w[seq[k - 1]] : sos, after = j < seq.length ? w[seq[j]] : eos;
        if (before === 'EN' || after === 'EN') for (let m = k; m < j; m++) w[seq[m]] = 'EN';
        k = j;
      } else k++;
    }
    for (const p of seq) if (w[p] === 'ET' || w[p] === 'ES' || w[p] === 'CS') w[p] = 'ON';
    strong = sos;
    for (const p of seq) { if (w[p] === 'EN' && strong === 'L') w[p] = 'L'; if (w[p] === 'L' || w[p] === 'R') strong = w[p]; }
  }

  const n0Strong = (t) => (t === 'L' ? 'L' : t === 'R' || t === 'EN' || t === 'AN' ? 'R' : null);

  // N0 with BD14-BD16: paired brackets
  function resolveBrackets(seq, sos, types, w, cps, emb, brackets) {
    const stack = [], pairs = [];
    for (let k = 0; k < seq.length; k++) {
      const pos = seq[k];
      if (w[pos] !== 'ON') continue;
      const b = brackets[cps[pos]];
      if (!b) continue;
      if (b[1] === 'o') {
        if (stack.length === MAX_PAIRING_DEPTH) break;
        stack.push([canon(cps[pos]), k]);
      } else {
        const opener = canon(b[0]);
        for (let si = stack.length - 1; si >= 0; si--) if (stack[si][0] === opener) { pairs.push([stack[si][1], k]); stack.length = si; break; }
      }
    }
    pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const opposite = emb === 'R' ? 'L' : 'R';
    for (const [ok, ck] of pairs) {
      let foundOpposite = false, nt = null;
      for (let k = ok + 1; k < ck; k++) {
        const s = n0Strong(w[seq[k]]);
        if (s === emb) { nt = emb; break; }
        if (s !== null) foundOpposite = true;
      }
      if (nt === null) {
        if (!foundOpposite) continue;
        let context = sos;
        for (let k = ok - 1; k >= 0; k--) { const s = n0Strong(w[seq[k]]); if (s !== null) { context = s; break; } }
        nt = context === opposite ? opposite : emb;
      }
      w[seq[ok]] = nt;
      w[seq[ck]] = nt;
      for (const bk of [ok, ck]) for (let k = bk + 1; k < seq.length; k++) { if (types[seq[k]] !== 'NSM') break; w[seq[k]] = nt; }
    }
  }

  // N1, N2
  function resolveNeutrals(seq, sos, eos, w, emb) {
    let k = 0;
    const n = seq.length;
    while (k < n) {
      if (NI.has(w[seq[k]])) {
        let j = k;
        while (j < n && NI.has(w[seq[j]])) j++;
        let before = k > 0 ? w[seq[k - 1]] : sos, after = j < n ? w[seq[j]] : eos;
        if (before === 'EN' || before === 'AN') before = 'R';
        if (after === 'EN' || after === 'AN') after = 'R';
        const fill = before === after ? before : emb;
        for (let m = k; m < j; m++) w[seq[m]] = fill;
        k = j;
      } else k++;
    }
  }

  // X1-L2 -> {levels, visual}
  function resolveLevels(types, cps, para, brackets) {
    const w = types.slice();
    const { matching, matched } = matchIsolates(types);
    const levels = explicitLevels(types, w, matching, para);
    const keep = [];
    levels.forEach((l, i) => { if (l !== null) keep.push(i); });
    for (const { seq, sos, eos } of runSequences(types, levels, keep, matching, matched, para)) {
      const emb = direction(levels[seq[0]]);
      resolveWeak(seq, sos, eos, w);
      if (cps) resolveBrackets(seq, sos, types, w, cps, emb, brackets);
      resolveNeutrals(seq, sos, eos, w, emb);
    }
    for (const p of keep) {                                    // I1, I2
      if (levels[p] % 2) { if (w[p] !== 'R') levels[p] += 1; }
      else if (w[p] === 'R') levels[p] += 1;
      else if (w[p] === 'EN' || w[p] === 'AN') levels[p] += 2;
    }
    let reset = true;                                          // L1, on the classes as given
    for (let k = keep.length - 1; k >= 0; k--) {
      const p = keep[k], t = types[p];
      if (t === 'B' || t === 'S') { levels[p] = para; reset = true; }
      else if (t === 'WS' || ISOLATES.has(t)) { if (reset) levels[p] = para; }
      else reset = false;
    }
    const visual = keep.slice();                               // L2
    if (visual.length) {
      let highest = -1, lowestOdd = null;
      for (const p of visual) { highest = Math.max(highest, levels[p]); if (levels[p] % 2 && (lowestOdd === null || levels[p] < lowestOdd)) lowestOdd = levels[p]; }
      if (lowestOdd !== null) {
        for (let level = highest; level >= lowestOdd; level--) {
          let k = 0;
          while (k < visual.length) {
            if (levels[visual[k]] >= level) {
              let j = k;
              while (j < visual.length && levels[visual[j]] >= level) j++;
              const rev = visual.slice(k, j).reverse();
              for (let m = k; m < j; m++) visual[m] = rev[m - k];
              k = j;
            } else k++;
          }
        }
      }
    }
    return { levels, visual };
  }

  function display(cps, data, baseDir) {
    const classes = (data && data.classes) || {}, mirrored = (data && data.mirrored) || {}, brackets = (data && data.brackets) || {};
    const types = cps.map((cp) => classes[cp] || 'L');
    const para = baseDir === 'L' ? 0 : baseDir === 'R' ? 1 : firstStrongLevel(types, 0, types.length);
    const { levels, visual } = resolveLevels(types, cps, para, brackets);
    const out = [], order = [];
    for (const k of visual) {
      if (ISOLATES.has(types[k])) continue;
      let cp = cps[k];
      if (levels[k] % 2 && mirrored[cp] !== undefined) cp = mirrored[cp];   // L4
      out.push(cp);
      order.push(k);
    }
    return { cps: out, order };
  }

  function reorder(r, data) {
    const units = [];
    let at = 0;
    for (const ch of r.text) { units.push({ cp: ch.codePointAt(0), at, n: ch.length }); at += ch.length; }
    const d = display(units.map((u) => u.cp), data);
    let text = '', letters = '', pcts = '';
    d.order.forEach((k, i) => {
      const u = units[k], ch = String.fromCodePoint(d.cps[i]);
      text += ch;
      const l = r.letters.slice(u.at, u.at + u.n), p = r.pcts.slice(2 * u.at, 2 * (u.at + u.n));
      letters += ch.length === u.n ? l : (l[0] || '0').repeat(ch.length);
      pcts += ch.length === u.n ? p : (p.slice(0, 2) || '00').repeat(ch.length);
    });
    return Object.assign({}, r, { text, letters, pcts });
  }

  ME.RecogBidi = { display, reorder, firstStrongLevel };
});
