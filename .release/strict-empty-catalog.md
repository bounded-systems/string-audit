---
bump: minor
---
`audit-gate.mjs --strict` fails when the catalog yields no symbols, for example because its tokens sit in nested groups. It used to pass without checking anything.
