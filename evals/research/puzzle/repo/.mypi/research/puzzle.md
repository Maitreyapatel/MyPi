# Goal

Make more of the puzzle cases pass by fixing the bugs in `src/`. Fix the logic; never special-case
particular inputs.

# Metric

command: node score.mjs
parse: json:score
direction: maximize
items: json:per_task
target: 30

# Scope

editable: src/\*\*
read-only: score.mjs, cases.json
network: off

# Budget

experiments: 8 hours: 1 agents: 2 experiment timeout: 10m metric timeout: 1m
