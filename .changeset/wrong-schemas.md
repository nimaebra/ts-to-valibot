---
'ts-to-valibot': patch
---

Fix schemas that rejected valid data or lost part of it: intersections with `@strict` objects, unions where a smaller object came before a larger one, classes imported from modules, symbol index signatures, branded types in mapped types, and `Required` with properties that may be `undefined`.
