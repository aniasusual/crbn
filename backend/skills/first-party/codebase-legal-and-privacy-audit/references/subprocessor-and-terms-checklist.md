# Codebase Subprocessor & Privacy/Terms Audit Checklist

## 1. Subprocessor Discovery Map (Verify in `package.json` & `src/`)
| Category | Common Packages / Endpoints | Data Disclosed |
|---|---|---|
| **LLM / AI Providers** | `openai`, `@anthropic-ai/sdk`, `@google/genai`, `fal`, `elevenlabs` | User prompts, uploaded files/audio; check zero-data-retention / training opt-out terms |
| **Payments** | `stripe`, `@paddle/*`, `lemonsqueezy` | Billing email, plan tier, payment token (card numbers stay on processor) |
| **Auth & DB** | `@supabase/*`, `@clerk/*`, `supertokens`, `pg`, `drizzle-orm` | Account email, IP, session tokens, application records |
| **Analytics & Errors** | `posthog-js`, `@sentry/*`, `ga4`, `gtm` | Pageviews, click events, stack traces (scrub PII/tokens!) |
| **Email / Messaging** | `resend`, `loops`, `twilio`, `nodemailer` | Recipient email/phone, transactional & lifecycle message bodies |

## 2. Conditional Terms & Privacy Sections (Include What Matches the Real Product)
1. **Data Collection, Purpose & Retention** (exact fields stored in code + how a user exports/deletes their data; require founder-confirmed entity name & contact email).
2. **AI Input/Output & Subprocessor Disclosure** *(include when LLM/media SDKs exist in code)*.
3. **Billing, Renewal, Cancellation, or Return Rules** *(match to recurring subscription, one-time/IAP purchase, or physical fulfillment — ask founder if policy is unconfirmed)*.
4. **Acceptable Use, Governing Jurisdiction (ask founder), Liability Cap & Warranty Disclaimer**.
