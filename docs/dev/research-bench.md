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
runs per run.

### 0.20.3 (before 0.21)

| scenario      | wins kept | false keeps/run | harm kept | true gain | overstated by | confirmed (real) | confirmed (not real) | metric runs |
| ------------- | --------- | --------------- | --------- | --------- | ------------- | ---------------- | -------------------- | ----------- |
| clean         | 100%      | 0.35            | 0         | 3.50      | 0.00          | 20/20            | 0                    | 61          |
| noisy         | 53%       | 0.15            | 0         | 4.00      | 0.29          | 15/20            | 0                    | 47          |
| tasks         | 20%       | 0.40            | 0         | 0.50      | 0.79          | 3/20             | 0                    | 49          |
| tasks-margin3 | 3%        | 0.10            | 0         | 0.09      | 0.43          | 1/20             | 0                    | 21          |
| timing        | 50%       | 0.20            | 0         | 39.68     | 16.62         | 10/20            | 0                    | 69          |

First decision (layer 0), share of changes kept and metric runs per change:

| noise  | baseline runs | does nothing | 2-noise-width win | runs per change |
| ------ | ------------- | ------------ | ----------------- | --------------- |
| normal | 2             | 17%          | 79%               | 5.0             |
| normal | 3             | 12%          | 85%               | 5.0             |
| normal | 5             | 9%           | 92%               | 5.0             |
| tasks  | 2             | 15%          | 78%               | 3.9             |
| tasks  | 3             | 10%          | 85%               | 4.6             |
| tasks  | 5             | 9%           | 93%               | 5.0             |
| shock  | 2             | 11%          | 39%               | 4.3             |
| shock  | 3             | 6%           | 37%               | 4.8             |
| shock  | 5             | 4%           | 39%               | 5.0             |

What it shows: about one change in ten that does nothing is kept, even on a clean metric, because
the noise floor treats a 2- to 5-run estimate of the noise as exact. With no minimum improvement
set, calibration measures every change 5 times, whatever a run costs.
