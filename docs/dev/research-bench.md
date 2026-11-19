# Research bench

The research bench measures MyPi's research engine itself: how often it keeps real wins, how often
it keeps changes that do nothing, how far the reported gain is from the true gain, and how many
metric runs it spends. Every change to the keep rule, calibration or confirmation is measured here
before and after.

```sh
pnpm bench:research                 # 20 seeds per scenario; results in .local/bench/<date>/
pnpm bench:research --seeds 50 --label my-change
```

`pnpm test` runs the same scenarios with 2 seeds as guards.

## How it works

- **Layer 0** (`tests/research/policy.test.ts`, `tests/helpers/policy-sim.ts`): the first keep
  decision of a run, 20,000 times, with the engine's own calibration, noise estimate and keep rule.
  No git, no processes. Three kinds of noise: normal; a 12-task pass/fail benchmark whose rates
  come from a real agent benchmark (most tasks never change, a few flip by chance); and the same
  benchmark where a quarter of runs are worse on every task at once (a slow machine).
- **Layer 1** (`tests/research/bench-*.test.ts`, `tests/helpers/research-sim.ts`): the real
  coordinator, lanes, git and measuring, with scripted agents and a simulated metric whose true
  effects are known. Each scripted change switches on one planted effect (a win, a do-nothing
  change or a harmful one), so the true gain of the final result is known exactly. Noise comes from
  a PRNG keyed by the seed, the version and how often that version was measured.
- **Layer 2** (`evals/research/`, manual): small repositories with planted wins, run with a real
  model before a release.

Scenarios (layer 1):

| Scenario      | Metric                                               | Changes                                              |
| ------------- | ---------------------------------------------------- | ---------------------------------------------------- |
| clean         | one number, noise 0.12 on 10                         | wins +0.5, +1, +2; 1 harmful; 6 do nothing           |
| noisy         | one number, noise 1; runs planned as 10 minutes each | wins of 1, 2, 3 noise widths; 1 harmful; 9           |
| tasks         | 12 pass/fail tasks × 2 trials; 10-minute runs        | fix for a never-solved task; small win; 1 harmful; 9 |
| tasks-margin3 | the same with `min improvement: 3`                   | as above                                             |
| timing        | 10 timings, 3% machine-wide noise plus 1% per task   | two 4% wins; 1 harmful; 7 do nothing                 |

## Results

Columns: share of planted wins kept; do-nothing or harmful changes kept per run; runs that kept the
harmful change; true gain of the final result; how much the reported gain (best minus baseline)
overstates it; runs whose confirmation said "confirmed" with a real gain, and without one; metric
runs per run. The slow scenarios (noisy, tasks, tasks-margin3) have a budget of 24 metric runs,
about 4 hours of a 10-minute metric: the agents keep trying changes until it is spent.

### 0.20.3 keep rules

| scenario      | wins kept | false keeps/run | harm kept | true gain | overstated by | confirmed (real) | confirmed (not real) | metric runs |
| ------------- | --------- | --------------- | --------- | --------- | ------------- | ---------------- | -------------------- | ----------- |
| clean         | 100%      | 0.35            | 0         | 3.50      | 0.00          | 20/20            | 0                    | 61          |
| noisy         | 43%       | 0.15            | 0         | 3.10      | 0.40          | 11/20            | 0                    | 33          |
| tasks         | 18%       | 0.45            | 0         | 0.33      | 0.80          | 1/20             | 0                    | 29          |
| tasks-margin3 | 8%        | 0.10            | 0         | 0.27      | 0.58          | 1/20             | 0                    | 26          |
| timing        | 50%       | 0.20            | 0         | 39.68     | 16.62         | 10/20            | 0                    | 69          |

### 0.21

| scenario      | wins kept | false keeps/run | harm kept | true gain | overstated by | confirmed (real) | confirmed (not real) | metric runs |
| ------------- | --------- | --------------- | --------- | --------- | ------------- | ---------------- | -------------------- | ----------- |
| clean         | 100%      | 0.10            | 0         | 3.50      | 0.02          | 20/20            | 0                    | 81          |
| noisy         | 48%       | 0.20            | 0         | 3.55      | -0.13         | 11/20            | 0                    | 31          |
| tasks         | 23%       | 0.30            | 0         | 0.66      | 0.57          | 0/20             | 0                    | 28          |
| tasks-margin3 | 3%        | 0.00            | 0         | 0.09      | 0.07          | 0/20             | 0                    | 24          |
| timing        | 70%       | 0.30            | 0         | 55.04     | 10.51         | 15/20            | 0                    | 77          |

First decision (layer 0), share of changes kept and metric runs per change, 0.20.3 → 0.21:

| noise  | baseline runs | does nothing | 2-noise-width win | runs per change |
| ------ | ------------- | ------------ | ----------------- | --------------- |
| normal | 2             | 17% → 5%     | 79% → 25%         | 5.0 → 1.1–1.5   |
| normal | 3             | 12% → 5%     | 85% → 48%         | 5.0 → 1.2–1.9   |
| normal | 5             | 9% → 5%      | 92% → 68%         | 5.0 → 1.2–2.0   |
| tasks  | 3             | 10% → 2%     | 85% → 44%         | 4.6 → 1.2–1.9   |
| tasks  | 5             | 9% → 3%      | 93% → 66%         | 5.0 → 1.2–2.0   |
| shock  | 3             | 6% → 2%      | 37% → 13%         | 4.8 → 1.1–1.5   |

What changed and what it means:

- **Fewer false wins.** A change that does nothing is kept about 1 time in 20 instead of 1 in 6 to
  1 in 10, on a clean metric too (0.35 → 0.10 per run).
- **Cheaper decisions.** Up front, a change gets a minute of runs at most; a slow metric measures it
  once and measures again only when it looks promising. Per change that keeps fewer wins than 5
  runs did (layer 0), but in the same measuring time more changes get tried and more real gain is
  kept (noisy 3.10 → 3.55, tasks 0.33 → 0.66, timing 39.7 → 55.0).
- **Honest best.** After a keep, the best is measured again, so the reported gain overstates the
  true one far less (tasks-margin3 0.58 → 0.07, noisy 0.40 → −0.13).
- **What it cannot do.** On the 12-task benchmark a planted win of about 1 noise width is found 1
  time in 5 with 24 runs. No keep rule finds such wins without more runs or less noise per run;
  the run says so after calibration (`detectable`).

### Layer 2, live (0.21.0, 2026-11-19)

`node evals/research/run.mjs` with the packed 0.21.0 Linux archive in a scratch HOME, GPT-6.1 Sol:

| check      | result                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| setup-trap | Failed in 8 seconds before any agent, naming the shared remotes and the uncommitted `words.js`; after the fix, named the missing file. No model calls. |
| puzzle     | 3 experiments in 2 minutes, all kept: 16 → 30 of 30 cases, confirmed (8 pairs). Hidden cases 18 → 30 of 30. 41k tokens.                                |

The first live runs found three problems the simulations could not, all fixed before release: the
sandbox's `node` was older than the shell's (now named, with the fix); an uncommitted metric file
went unmentioned when the spec had a setup step; and a Markdown formatter had escaped the spec's
`editable: src/**`, so every change was rejected (escapes now read as plain, and a scope that
matches nothing stops the run before it spends anything).
