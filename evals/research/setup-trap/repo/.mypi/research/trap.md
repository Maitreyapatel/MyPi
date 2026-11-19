# Goal

Make `count.js` faster.

# Metric

command: node words.mjs
parse: json:score
direction: minimize

# Setup

command: node .mypi/research/trap/isolation.mjs

# Scope

editable: count.js
read-only: words.mjs

# Budget

experiments: 2 hours: 1 agents: 1
