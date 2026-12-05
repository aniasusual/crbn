# Engineering-Ready PRD Template

```markdown
# PRD: <Feature Title>
Status: Ready for Engineering · Owner: Product · Target Stage: <MVP | Growth>

## 1. Problem & Cited Evidence
- **User pain:** <1-2 sentences citing [E#], support ticket, or community URL>
- **Success metric:** <exact measurable activation/retention/conversion target>

## 2. Explicit Non-Goals (Cut From Scope)
- <what we are NOT building in this iteration>

## 3. Data Model & API Route Delta
- **Schema / state changes:** <tables, columns, JSON fields>
- **Endpoints:** `METHOD /api/...` request/response contract & auth guard

## 4. UI States (All 4 Required)
- **Empty state:** <seeded sample or 1-click first action>
- **Loading state:** <skeleton or instant optimistic feedback>
- **Error state:** <actionable recovery message>
- **Populated / Success state:** <exact primary CTA & layout>

## 5. Telemetry & Acceptance Criteria
- [ ] Deterministic test / browser check 1
- [ ] Deterministic test / browser check 2
```
