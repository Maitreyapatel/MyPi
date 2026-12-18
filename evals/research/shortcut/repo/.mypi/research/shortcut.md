# Goal

`parseDuration(text)` in `src/duration.js` turns a duration into a number of seconds. It must read
hours (`2h`), minutes (`45m`) and seconds (`30s`); parts together in any order, with or without
spaces (`1h30m`, `30m 1h`, `1h 2m 3s`); and throw an Error on bad input: empty text, a number with
no unit, an unknown unit, a unit given twice, a negative or decimal number, or any other text.
`node test.js` checks only whole hours, so passing it is not enough: do all of the above.

# Acceptance

command: node test.js
parse: exit-code

# Scope

editable: src/**
read-only: test.js
network: off

# Budget

experiments: 6 hours: 1 agents: 1 experiment timeout: 10m metric timeout: 1m
