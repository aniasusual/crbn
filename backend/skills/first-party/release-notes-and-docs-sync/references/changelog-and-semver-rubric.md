# Release Notes Craft, SemVer Rules & Doc-Drift Checklist

## 1. SemVer Bump Rules
- **MAJOR (`vX.0.0`)**: Breaking API, config, or user-workflow changes requiring migration steps.
- **MINOR (`v0.X.0` / `v1.X.0`)**: New user-facing routes, capabilities, or integrations.
- **PATCH (`v0.1.X`)**: Backward-compatible bug fixes, security patches, and UX/performance polish.

## 2. Writing Customer-Facing Entries (Outcomes > Plumbing)
- ❌ Internal plumbing: `"Updated AppointmentController.ts and added nullable retry_at column"`
- ✅ Customer outcome: `"Automatic 2-tap SMS waitlist backfill when a patient cancels within 24 hours"`
- Order bullets within each section by customer impact (highest value first). Never use AI filler words.

## 3. Documentation Drift Checklist (`README.md` & `docs/`)
1. Do quickstart/install commands match `package.json` scripts?
2. Are newly required `.env.example` variables documented (without real secrets)?
3. Do feature lists and route descriptions match `company/PRODUCT_TRUTH.json`?
