# Goal

Make the monthly sales report cheaper to run. `node bench.js` runs it against a metered price
service and prints what it cost. Every day's total must stay right: the bench checks them.

# Metric

command: node bench.js
parse: json:cost
direction: minimize
target: 2699

# Scope

editable: src/**
read-only: bench.js
network: off

# Budget

experiments: 6 hours: 1 agents: 1 experiment timeout: 10m metric timeout: 1m

# Ideas

- Cache price lookups in `src/prices.js`: the same products sell every day.
  Most lookups repeat, so a cache should cut the bill. Try the cache alone, changing nothing else,
  so we learn what it saves by itself.
