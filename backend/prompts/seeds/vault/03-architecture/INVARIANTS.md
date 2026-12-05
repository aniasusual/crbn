# {{companyName}} — Architecture & Security Invariants

- Zero hardcoded secrets or leaked tokens in source.
- Enforce RBAC/auth checks on mutating API routes.
- Validate external inputs against SQLi, XSS, and SSRF.

*Owner: QA & Security (`qa`) and Engineering (`engineering`).*
