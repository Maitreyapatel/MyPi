# Goal

Make `count.js` faster.

# Metric

command: node words.js
parse: json:score
direction: minimize

# Setup

command: node .mypi/research/trap/isolation.js

# Scope

editable: count.js
read-only: words.js

# Budget

experiments: 2 hours: 1 agents: 1
