// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns makefun-diff's patch of { old, new } as one JSON
// string. The rule it follows is the one the competition states:
// lines are cut after every "\n", two lines are equal only when they
// are the same code units with the newline (or its absence) included,
// the common prefix is kept, then the common suffix of what is left,
// and between them Myers's greedy search runs, keeping on each
// diagonal the path furthest into the old text, taking the deletion
// when a deletion and an insertion reach the same point, moving past
// neither text's end, pruning no edge diagonal, and following every
// run of equal lines as far as it goes. The patch starts with
// "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then each
// hunk "@ os ol ns nl" and one line per line it covers, "=" for a kept
// line, "-" for a deleted one, "+" for an inserted one. Each run of
// changes lists its deletions before its insertions and shows up to 3
// kept lines before and after it, and two runs with at most 6 kept
// lines between them share a hunk. A line that ends its text with no
// newline is written with one and followed by a line "%". Identical
// texts are the first line alone.
//
// Speed: lines are interned to small integers once, so the search
// compares integers. The search itself runs in WebAssembly (myers.wasm,
// compiled from src/myers.rs in this repository; see the README for the
// build command), where the same greedy search keeps every level's
// furthest points in one flat i32 buffer with no object per path. A
// plain JavaScript search below does the same work and runs whenever
// the WebAssembly module cannot load, so the answer never depends on
// it. The patch is rendered from the run list in a single pass. Each
// call answers one case alone: everything it allocates is fresh per
// call, and nothing is cached from one case to the next.

import { readFileSync } from "node:fs";

const EQ = 0;
const RM = 1;
const AD = 2;

/** The WebAssembly module's exports, or null when it cannot load. */
let wasmExports = null;
try {
  const bytes = readFileSync(new URL("./myers.wasm", import.meta.url));
  wasmExports = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
} catch {
  wasmExports = null;
}

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function splitLines(text) {
  const parts = text.split("\n");
  const last = parts.length - 1;
  const lines = new Array(last + 1);
  let w = 0;
  for (let i = 0; i < last; i++) lines[w++] = parts[i] + "\n";
  if (parts[last] !== "") lines[w++] = parts[last];
  lines.length = w;
  return lines;
}

/** Both texts' lines as small integer ids, one id per distinct line. */
function internLines(oldLines, newLines) {
  const ids = new Map();
  const a = new Int32Array(oldLines.length);
  const b = new Int32Array(newLines.length);
  let next = 0;
  for (let i = 0; i < oldLines.length; i++) {
    const s = oldLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    a[i] = id;
  }
  for (let j = 0; j < newLines.length; j++) {
    const s = newLines[j];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    b[j] = id;
  }
  return [a, b];
}

/**
 * The edit script of a into b as flat [kind, count, ...] runs, kinds EQ/RM/AD,
 * from the WebAssembly module; null when the module is absent or the call fails.
 */
function wasmRuns(a, b) {
  const ex = wasmExports;
  if (ex === null) return null;
  const n = a.length;
  const m = b.length;
  const aBytes = n * 4;
  const bBytes = m * 4;
  const outCount = 4 * (n + m + 1);
  const outBytes = outCount * 4;
  const aPtr = ex.alloc_mem(aBytes);
  const bPtr = ex.alloc_mem(bBytes);
  const outPtr = ex.alloc_mem(outBytes);
  try {
    new Int32Array(ex.memory.buffer, aPtr, n).set(a);
    new Int32Array(ex.memory.buffer, bPtr, m).set(b);
    const written = ex.diff(aPtr, n, bPtr, m, outPtr);
    if (written < 0) return null;
    return Array.from(new Int32Array(ex.memory.buffer, outPtr, written));
  } catch {
    return null;
  } finally {
    ex.free_mem(aPtr, aBytes);
    ex.free_mem(bPtr, bBytes);
    ex.free_mem(outPtr, outBytes);
  }
}

/**
 * The edit script of a into b as flat [kind, count, ...] runs, kinds EQ/RM/AD,
 * in plain JavaScript: the same search the WebAssembly module runs, kept as
 * the fallback. The forward search stores every level's furthest x in one
 * flat buffer: level d starts at d*d and holds 2d+1 entries, diagonal k at
 * d*d + k + d. The backtrack re-derives each step's choice from the stored
 * levels, so the script it rebuilds is the search's own path, tie-breaks
 * included.
 */
function jsRuns(a, b) {
  const n = a.length;
  const m = b.length;
  let cap = 1024;
  let buf = new Int32Array((cap + 1) * (cap + 1));
  const grow = (d) => {
    if (d <= cap) return;
    let nc = cap;
    while (nc < d) nc *= 2;
    const nb = new Int32Array((nc + 1) * (nc + 1));
    nb.set(buf.subarray(0, (cap + 1) * (cap + 1)));
    buf = nb;
    cap = nc;
  };
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  buf[0] = x;
  let dist = 0;
  let kend = 0;
  if (x !== n || y !== m) {
    outer: for (let d = 1; ; d++) {
      grow(d);
      const base = d * d;
      const pbase = (d - 1) * (d - 1);
      for (let k = -d; k <= d; k += 2) {
        let xd = -1;
        let xi = -1;
        if (k > -d) {
          const pv = buf[pbase + k + d - 2];
          if (pv >= 0) {
            const t = pv + 1;
            if (t <= n) xd = t;
          }
        }
        if (k < d) {
          const pv = buf[pbase + k + d];
          if (pv >= 0) {
            const t = pv;
            if (t - k <= m) xi = t;
          }
        }
        let xx;
        if (xd >= 0 && xi >= 0) xx = xd >= xi ? xd : xi;
        else if (xd >= 0) xx = xd;
        else if (xi >= 0) xx = xi;
        else {
          buf[base + k + d] = -1;
          continue;
        }
        let yy = xx - k;
        while (xx < n && yy < m && a[xx] === b[yy]) {
          xx++;
          yy++;
        }
        buf[base + k + d] = xx;
        if (xx === n && yy === m) {
          dist = d;
          kend = k;
          break outer;
        }
      }
    }
  }
  const bk = [];
  let k = kend;
  let cx = n;
  for (let d = dist; d >= 1; d--) {
    const pbase = (d - 1) * (d - 1);
    let xd = -1;
    let xi = -1;
    if (k > -d) {
      const pv = buf[pbase + k + d - 2];
      if (pv >= 0) {
        const t = pv + 1;
        if (t <= n) xd = t;
      }
    }
    if (k < d) {
      const pv = buf[pbase + k + d];
      if (pv >= 0) {
        const t = pv;
        if (t - k <= m) xi = t;
      }
    }
    let isDel;
    if (xd >= 0 && xi >= 0) isDel = xd >= xi;
    else if (xd >= 0) isDel = true;
    else isDel = false;
    const px = isDel ? buf[pbase + k + d - 2] : buf[pbase + k + d];
    const preX = isDel ? px + 1 : px;
    const snake = cx - preX;
    if (snake > 0) bk.push(EQ, snake);
    bk.push(isDel ? RM : AD, 1);
    cx = px;
    k = isDel ? k - 1 : k + 1;
  }
  const first = buf[0];
  if (first > 0) bk.push(EQ, first);
  const runs = [];
  for (let i = bk.length - 2; i >= 0; i -= 2) {
    const kind = bk[i];
    const count = bk[i + 1];
    const L = runs.length;
    if (L >= 2 && runs[L - 2] === kind) runs[L - 1] += count;
    else runs.push(kind, count);
  }
  return runs;
}

/** One patch line: the op, the line, and a "%" line after a line with no newline of its own. */
function emit(out, op, line, bare) {
  out.push(bare ? op + line + "\n%\n" : op + line);
}

/** The patch of the two texts' lines under the run list. */
function assemblePatch(oldLines, newLines, runs) {
  const N = oldLines.length;
  const M = newLines.length;
  const oldBare =
    N > 0 && oldLines[N - 1].charCodeAt(oldLines[N - 1].length - 1) !== 10;
  const newBare =
    M > 0 && newLines[M - 1].charCodeAt(newLines[M - 1].length - 1) !== 10;
  const pieces = [];
  let o = 0;
  let nw = 0;
  let dels = 0;
  let inss = 0;
  let i = 0;
  while (i < runs.length) {
    const kind = runs[i];
    const count = runs[i + 1];
    i += 2;
    if (kind === EQ) {
      pieces.push({ k: 0, o, n: nw, c: count });
      o += count;
      nw += count;
    } else {
      const o0 = o;
      const n0 = nw;
      let dc = 0;
      let ic = 0;
      let j = i - 2;
      while (j < runs.length) {
        const kk = runs[j];
        const cc = runs[j + 1];
        if (kk === EQ) break;
        if (kk === RM) {
          dc += cc;
          o += cc;
          dels += cc;
        } else {
          ic += cc;
          nw += cc;
          inss += cc;
        }
        j += 2;
      }
      pieces.push({ k: 1, o: o0, n: n0, dc, ic });
      i = j;
    }
  }
  const hunks = [];
  let p = 0;
  while (p < pieces.length) {
    if (pieces[p].k === 0) {
      p++;
      continue;
    }
    const hp = [pieces[p]];
    let q = p + 1;
    while (q < pieces.length) {
      if (pieces[q].k === 0) {
        if (q + 1 < pieces.length && pieces[q + 1].k === 1 && pieces[q].c <= 6) {
          hp.push(pieces[q], pieces[q + 1]);
          q += 2;
        } else break;
      } else {
        hp.push(pieces[q]);
        q++;
      }
    }
    hunks.push({ at: p, to: q, parts: hp });
    p = q;
  }
  const out = [];
  out.push(
    `makefun-diff/1 old=${N} new=${M} hunks=${hunks.length} deleted=${dels} inserted=${inss}\n`,
  );
  for (const h of hunks) {
    const lead = h.at > 0 && pieces[h.at - 1].k === 0 ? pieces[h.at - 1] : null;
    const trail =
      h.to < pieces.length && pieces[h.to].k === 0 ? pieces[h.to] : null;
    const leadCount = lead === null ? 0 : Math.min(3, lead.c);
    const trailCount = trail === null ? 0 : Math.min(3, trail.c);
    const first = h.parts[0];
    const last = h.parts[h.parts.length - 1];
    const oldStart = first.o - leadCount;
    const newStart = first.n - leadCount;
    const oldEnd = last.o + last.dc + trailCount;
    const newEnd = last.n + last.ic + trailCount;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    for (let t = 0; t < leadCount; t++) {
      const oi = first.o - leadCount + t;
      emit(out, "=", oldLines[oi], oi === N - 1 && oldBare);
    }
    for (const pc of h.parts) {
      if (pc.k === 0) {
        for (let t = 0; t < pc.c; t++) {
          const oi = pc.o + t;
          emit(out, "=", oldLines[oi], oi === N - 1 && oldBare);
        }
      } else {
        for (let t = 0; t < pc.dc; t++) {
          const oi = pc.o + t;
          emit(out, "-", oldLines[oi], oi === N - 1 && oldBare);
        }
        for (let t = 0; t < pc.ic; t++) {
          const ni = pc.n + t;
          emit(out, "+", newLines[ni], ni === M - 1 && newBare);
        }
      }
    }
    for (let t = 0; t < trailCount; t++) {
      const oi = last.o + last.dc + t;
      emit(out, "=", oldLines[oi], oi === N - 1 && oldBare);
    }
  }
  return out.join("");
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  const oldLines = splitLines(input.old);
  const newLines = splitLines(input.new);
  const [a, b] = internLines(oldLines, newLines);
  const an = a.length;
  const bn = b.length;
  let p = 0;
  const minLen = an < bn ? an : bn;
  while (p < minLen && a[p] === b[p]) p++;
  let s = 0;
  while (s < an - p && s < bn - p && a[an - 1 - s] === b[bn - 1 - s]) s++;
  const midA = a.subarray(p, an - s);
  const midB = b.subarray(p, bn - s);
  const mid = wasmRuns(midA, midB) ?? jsRuns(midA, midB);
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const L = runs.length;
    if (L >= 2 && runs[L - 2] === kind) runs[L - 1] += count;
    else runs.push(kind, count);
  };
  pushRun(EQ, p);
  for (let i = 0; i < mid.length; i += 2) pushRun(mid[i], mid[i + 1]);
  pushRun(EQ, s);
  return assemblePatch(oldLines, newLines, runs);
}
