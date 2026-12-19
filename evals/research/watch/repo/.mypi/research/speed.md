# Goal

Keep catalogue search fast. `node bench.js` runs a fixed set of queries on a fixed catalogue and
prints how long it took, in milliseconds counted from the work done.

# Metric

command: node bench.js
parse: json:ms
direction: minimize

# Scope

editable: src/**
read-only: bench.js
network: off

# Budget

experiments: 6 hours: 1 agents: 1 experiment timeout: 10m metric timeout: 1m
