# Application Deployment Request

Request Mode: `{{mode}}`
{{customDomainDirective}}

## Saved Deployment State
```json
{{existingDeploymentJson}}
```

## Available Authentication & GitHub Context
{{authSummary}}

---

## How to Approach Deployment

Do **not** follow a rigid, one-size-fits-all recipe. Inspect what the user actually built, decide the deployment plan together with the user, and make sure every real part of their application is deployed and connected end-to-end.

### 1. Understand Every Active Part of This Application
- Inspect the codebase to identify all components that this specific project actually uses — and ignore untouched starter/template files that the application never calls.
- Check for every piece that would break in production if forgotten:
  - **Client surface(s)**: Web frontend, mobile app (native iOS/Android preview/build vs mobile web), 3D/WebAssembly assets, or multi-app monorepo packages.
  - **Backend / Realtime / Workers**: HTTP APIs, persistent WebSockets, background workers, or scheduled jobs.
  - **Data & Storage**: Databases, schema migrations/seed steps, SQLite or local file-upload persistence requirements.
  - **Configuration**: Environment variables referenced in code, third-party API keys, CORS origins, and auth callback/redirect URLs.

### 2. Decide the Plan With the User
- When `mode` is `redeploy` or `verify_domain` and `Saved Deployment State` already covers every active part of the app, proceed directly with the existing target(s) unless a new component or blocker requires user input.
- Otherwise, talk with the user via `ask` before deploying:
  - Briefly state what active components you detected in their app so they see nothing is missed and nothing unnecessary is added.
  - Offer clear, practical hosting/deployment choices suited to their architecture (for example, how they want to host frontend, backend, and database, or for mobile apps whether they want mobile web, Expo Go / EAS preview, or native iOS/Android builds, plus an optional custom domain) and let them choose any platform or setup they prefer.

### 3. Deploy & Connect Every Agreed Component Without Dropping Any Piece
- Once the user confirms their choices, track every agreed component and wiring step in `todo` so no part is forgotten mid-flight (such as running DB migrations, setting cloud environment variables, deploying the backend before baking its live HTTPS URL into frontend/mobile builds, and updating CORS/auth redirect URLs).
- **Credentials**: Check `Available Authentication & GitHub Context` (or `deployment_credentials({ action: "list" })`). Whenever a provider token is needed, request it via `deployment_credentials({ action: "request", provider, tier, keys })` with the provider's official HTTPS token-creation page in `token_url` — never ask the user to paste secret tokens in plain chat and never commit secrets to Git.
- **Tooling**: Search and install official provider plugins/skills via `marketplace_search` / `marketplace_install_plugin` when useful, test builds locally before pushing, and pass non-interactive flags (`--yes`, token flags, `CI=1`) so CLI commands do not hang waiting on TTY stdin.
- **Custom Domains**: When attaching or verifying a custom domain, configure it on the user's chosen host, check live HTTPS/DNS status, and pass `custom_domain` (including any required `A` / `AAAA` / `CNAME` / `TXT` `dns_records` when `status` is `"pending_dns"`) to `register_deployment` so the user can copy DNS records and click **Verify DNS & SSL** in the workspace bar.

### 4. Verify End-to-End & Register Links
- Test every deployed service live (not just that a page loads, but that APIs, assets, and connected services respond properly). If anything fails, inspect the provider's build/runtime logs, fix it, and redeploy.
- Call `register_deployment({ live_url, backend_url, github_repo_url, services, custom_domain })` including `dashboard_url` links for each deployed service so the workspace top bar stays accurate.
- Reply with a clear summary of all live URLs, platform dashboard links, mobile preview/install links (if applicable), and any pending DNS records.
