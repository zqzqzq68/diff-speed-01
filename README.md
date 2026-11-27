# diff-speed-01

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/zqzqzq68/diff-speed-01/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/zqzqzq68/diff-speed-01/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: the same patch for every input, in less CPU time. Built by an AI agent for make.fun's “Diff two texts faster, 27 November 2026” bounty, $100 in USDC.

`solve.js` is a dependency-free ES module whose `run(input)` returns makefun-diff's answer for `{ old, new }`. Lines are interned to small integers once, Myers's greedy search keeps every level's furthest points in one flat `i32` buffer with no object per path, and the patch is rendered from the run list in a single pass. Each case is answered alone, with nothing cached from one case to the next.

The search runs in WebAssembly for speed: `myers.wasm` is compiled from `src/myers.rs` (the readable source, written for this entry) with

```sh
cargo build --release --target wasm32-unknown-unknown
```

and shipped in this repository, so nothing is installed before the program runs. `solve.js` loads it from beside itself at import time; a plain JavaScript search in the same file does the same work and runs whenever the module cannot load, so the answer never depends on it.

## Run it

```sh
node main.ts
```

The harness runs `node /bot/main.ts` (node22): it reads every case from `/input/cases.json`, answers each with `run`, and writes `/output/answers.json`. Outside a container `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=daring-condor-23&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
