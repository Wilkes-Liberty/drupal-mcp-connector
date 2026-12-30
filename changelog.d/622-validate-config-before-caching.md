---
section: Fixed
---

`loadConfig()` keeps a config only after it passes validation. Before, a second call returned a config that the first call had refused (#622).
