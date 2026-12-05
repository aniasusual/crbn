# Product Marketing Context

**Document version:** v1
**Last updated:** {{today}}
**Product stage:** {{stage}}

## Product Overview
**One-liner:** {{oneLiner}}
**What it does:** {{whatItDoes}}
**Product category:** Software application
**Product type:** Web / SaaS application (routes: {{routesLine}})
**Business model:** {{pricingLine}}

## Target Audience
**Target companies:** {{targetCompanies}}
**Decision-makers:** Founders, operators, and team leads in {{targetSegment}}
**Primary use case:** {{primaryUseCase}}
**Jobs to be done:**
- Automate core workflow reliably without manual busywork
**Use cases:**
{{featuresBlock}}

## Personas
| Persona | Cares about | Challenge | Value we promise |
|---------|-------------|-----------|------------------|
| Primary Buyer ({{personaBuyer}}) | Measurable ROI & fast setup | Manual status-quo friction | Verified automation across {{routesLine}} |

## Problems & Pain Points
**Core problem:** {{primaryUseCase}}
**Why alternatives fall short:**
- Legacy tools require heavy manual configuration or generic workflows
**What it costs them:** Lost time, missed revenue, and manual operational overhead
**Emotional tension:** Frustration with repetitive manual coordination

## Competitive Landscape
**Direct:** Run `crbn_research({ source: "teardown" })` to populate cited direct competitors.
**Secondary:** Spreadsheets, manual scripts, and fragmented point tools.
**Indirect:** Doing the workflow manually in-house.

## Differentiation
**Key differentiators:**
{{featuresBlock}}
**How we do it differently:** Purpose-built workflow grounded in verified product routes ({{routesLine}}).
**Why that's better:** Faster time-to-value with transparent pricing ({{pricingLine}}).
**Why customers choose us:** Focused execution without enterprise bloat.

## Objections
| Objection | Response |
|-----------|----------|
| "How long does setup take?" | Self-serve workflow designed for immediate activation on {{routesLine}}. |

**Anti-persona:** Buyers seeking unrelated off-category custom consulting outside {{antiPersonaTarget}}.

## Switching Dynamics
**Push:** Status-quo manual work is slow and error-prone.
**Pull:** Verified capabilities ({{pullCapability}}).
**Habit:** Sticking with manual spreadsheets/checklists.
**Anxiety:** Migration effort and reliability — address with concrete live product proof.

## Customer Language
**How they describe the problem:**
- Populate verbatim buyer quotes via `crbn_research` (`reddit`, `hn`, `serp`).
**How they describe us:**
- "{{shortDescriptor}}"
**Words to use:** concrete numbers, shipped route/workflow names, plain operator language
**Words to avoid:** unlock, seamless, revolutionary, game-changing, supercharge, elevate, delve
**Glossary:**
| Term | Meaning |
|------|---------|
| {{companyName}} | {{shortDescriptor}} |

## Brand Voice
| Attribute | Means | Doesn't mean | Example line |
|-----------|-------|--------------|--------------|
| Direct & Technical | Lead with concrete outcomes and numbers | Dry jargon or hype | "{{shortDescriptor}}" |

**Tone by context:**
- Support: Direct, empathetic, leading with the exact fix or step in sentence 1
- Launch: Concrete workflow proof + demo video, zero hype
- Errors: Plain explanation of what happened and what to click next
- Sales: Peer-to-peer, signal-led, <= 90 words on cold Touch 1
- Social: Sharp practitioner insight backed by real UI or data
**Terms we own:** {{companyName}}
**Never use (and why):** unlock, seamless, revolutionary, game-changing, supercharge, elevate, delve, "it's not X, it's Y" — generic AI filler erodes buyer trust.

## Proof Points
**Metrics:** Cite only verified metrics from `company/PRODUCT_TRUTH.json` or real telemetry.
**Customers:** Cite named customers only after explicit founder sign-off.
**Testimonials:**
> Add verified customer quotes once approved by founder.
**Value themes:**
| Theme | Proof |
|-------|-------|
| Core workflow speed | Verified routes ({{routesLine}}) & live preview |

## Goals
**Business goal:** Acquire and activate qualified users in {{targetSegment}}
**Conversion action:** Primary signup / trial / booking action on `{{primaryRoute}}`
**Current metrics:** Baseline stage: `{{stage}}`

## Paid Ads (optional)
**Target CPA / ROAS:** Set from `pricing_tiers` ({{pricingLine}}) and allowable payback window
**Hard floor:** Enforce `00-charter/POLICIES.md` daily spend cap and CPA/CTR kill-switch
**Monthly budget and daily variance:** Bounded by `POLICIES.md`
**Conversions that count:**
| Action | Means | Value | Feeds bidding? |
|--------|-------|-------|----------------|
| Confirmed signup / lead | Completed conversion (never raw button click) | Derived from {{pricingLine}} | Yes |
**Known tracking weaknesses:** Verify pixels via `conversion-tracking` skill (`installed_sdks.ad_pixels`)
**Good lead vs. form fill:** Matches target audience ({{icpLabel}}) and excludes anti-personas
**Campaigns:** Stage in `PAUSED` / draft state pending Founder Red-Gate approval
**Agent may:** read, compare, flag, draft, recommend
**Agent may not (without approval):** change budgets or bids, pause or launch live spend, edit tracking, publish ads

## Learnings
*Decisions and tested lessons. Newest first. Keep it to about 20 active entries.*
| Date | Learning | Evidence | Applies to | Status |
|------|----------|----------|------------|--------|

## Changelog
*Newest first. One line per revision: what changed and why.*
- v1 ({{today}}) — Auto-seeded full 14-section initial context from `company/PRODUCT_TRUTH.json`.
