---
section: Security
---
Site grants now apply a matching `client:` (or bare client-id) deny, empty list, revoke, or malformed row even when a `sub:` row is selected. A `sub:` allow list still replaces client allows; deny on either row always wins.
