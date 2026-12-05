# Engineering-Ready PRD Template

```markdown
# PRD: <Feature Title>
Status: Ready for Engineering · Owner: Product · Target Stage: <MVP | Growth>

## 1. Problem & Cited Evidence
- **User pain:** <1-2 sentences citing [E#], support ticket, or community URL>
- **Success metric:** <exact measurable activation/retention/conversion target>

## 2. Explicit Non-Goals (Cut From Scope)
- <what we are NOT building in this iteration>

## 3. Technical & Interface Delta (Match Project Architecture)
- **State / schema / config changes:** <DB tables, state store, or file formats>
- **Routes / commands / APIs:** <HTTP endpoints, mobile screens, CLI flags/exit codes, or runtime events & auth guards>

## 4. User-Visible States & Error Handling
- **Initial / empty state:** <first-run experience>
- **In-progress / loading feedback:** <progress or responsiveness standard>
- **Failure / error state:** <honest, actionable error message — zero silent fallbacks>
- **Completed / success state:** <exact primary outcome>
## 5. Telemetry & Acceptance Criteria
- [ ] Deterministic test / browser check 1
- [ ] Deterministic test / browser check 2
```
