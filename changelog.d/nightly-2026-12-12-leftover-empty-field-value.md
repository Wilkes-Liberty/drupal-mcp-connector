---
section: Fixed
---
`drupal_report_missing_field` treats JSON:API empty relationship lists (`[null]`, `[{id:""}]`) as empty, matching field-completeness scoring.
