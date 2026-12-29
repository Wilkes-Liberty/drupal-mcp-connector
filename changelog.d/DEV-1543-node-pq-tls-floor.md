---
section: Changed
---
Raise the Node.js runtime floor from 20 to 22.20 so HTTPS can negotiate the hybrid post-quantum TLS group X25519MLKEM768. Node 20 (OpenSSL 3.0) is no longer supported. The container image stays on Node 24 LTS, which already bundles OpenSSL 3.5 (DEV-1543).
