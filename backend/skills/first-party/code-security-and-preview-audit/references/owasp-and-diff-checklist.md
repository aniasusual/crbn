# Single-Pass QA & Security Audit Checklist

## 1. Functional & UX Correctness
- **State & Async Races**: Double-click submit guards, stale closure overwrites, unhandled promise rejections, missing loading/error states.
- **Data Boundaries**: Empty arrays/null user records, timezone/currency rounding errors, pagination off-by-one bugs.
- **Visual & DOM Health**: Zero uncaught runtime errors, readable contrast, intact mobile viewport (`390x844`) without horizontal overflow.

## 2. High-Signal Security Audit (OWASP Top 10)
1. **Broken Access Control / IDOR**: Missing auth middleware on mutating/private API routes; trusting client-supplied `userId`/`orgId` instead of verified session identity.
2. **Hardcoded Secrets & Client Leaks**: API keys, JWT signing secrets, DB URIs, or `VITE_*`/`NEXT_PUBLIC_*` variables exposing server credentials to browser bundles.
3. **Injection**: String-interpolated SQL queries, shell command concatenation (`exec`/`spawn` with `shell: true` on user input), or path traversal (`../`) on file reads/writes.
4. **XSS & Open Redirects**: Unsanitized `dangerouslySetInnerHTML`, `javascript:` `href` values, or unvalidated post-login redirect URLs.
5. **SSRF & Unverified Webhooks**: Server-side `fetch()` on user URLs without private/metadata IP blocking; Stripe/GitHub/webhook handlers missing HMAC signature verification.

## 3. `bug_reproduction` Blackboard Payload Schema
```json
{
  "severity": "critical | high | medium | low",
  "verdict": "block | pass",
  "file": "src/api/checkout.ts",
  "line": 42,
  "category": "security | functional | ui_regression",
  "steps_to_reproduce": ["1. ...", "2. ..."],
  "expected": "HTTP 403 when session orgId !== resource orgId",
  "actual": "Returns full record without tenant check",
  "fix_guidance": "Enforce session.orgId match in WHERE clause and add unit test."
}
```
