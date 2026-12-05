# Codebase Subprocessor & Privacy/Terms Audit Checklist

## 1. Subprocessor Discovery Map (Verify in `package.json` & `src/`)
| Category | Common Packages / Endpoints | Data Disclosed |
|---|---|---|
| **LLM / AI Providers** | `openai`, `@anthropic-ai/sdk`, `@google/genai`, `fal`, `elevenlabs` | User prompts, uploaded files/audio; check zero-data-retention / training opt-out terms |
| **Payments** | `stripe`, `@paddle/*`, `lemonsqueezy` | Billing email, plan tier, payment token (card numbers stay on processor) |
| **Auth & DB** | `@supabase/*`, `@clerk/*`, `supertokens`, `pg`, `drizzle-orm` | Account email, IP, session tokens, application records |
| **Analytics & Errors** | `posthog-js`, `@sentry/*`, `ga4`, `gtm` | Pageviews, click events, stack traces (scrub PII/tokens!) |
| **Email / Messaging** | `resend`, `loops`, `twilio`, `nodemailer` | Recipient email/phone, transactional & lifecycle message bodies |

## 2. Essential SaaS Terms & Privacy Sections
1. **Data Collection, Purpose & Retention** (exact fields stored + how a user exports/deletes their account).
2. **AI Output & Input Ownership** (customer owns inputs/outputs; disclose third-party LLM subprocessors).
3. **Auto-Renewal, Cancellation & Refund Rules** (clear renewal cadence + 1-click self-serve cancel rule required in CA/FTC/EU).
4. **Acceptable Use, Liability Cap & Warranty Disclaimer**.
