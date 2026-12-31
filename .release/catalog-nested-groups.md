---
bump: minor
---
Catalogs with nested groups are read whole: a token in a group becomes a symbol with a dotted name, such as `page.title`. Groups used to be skipped without a word, so copy in them was never audited.
