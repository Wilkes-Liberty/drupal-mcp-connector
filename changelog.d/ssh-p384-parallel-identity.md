---
section: Docs
---
The shipped `config/config.example.json` still points `drushSsh.keyPath` at `~/.ssh/id_ed25519` and now documents an ECDSA P-384 identity beside it (`~/.ssh/id_ecdsa_p384`). Leave the example on the Ed25519 key until a login with the P-384 key is proven.
