# Managed Development Server & Live Preview Environment
- ACTIVE PORTS & RUNTIME STATUS:
  * Frontend ({{templateName}}): Running at {{previewUrl}} (PORT {{frontendPort}}).
  * Backend API Server: {{backendStatusLine}}
- LIVE RELOAD IS ACTIVE: Writing or editing code files automatically updates the running application in-memory on these exact ports without restarting the dev server.
{{backendModeRules}}
- DO NOT attempt to run dev servers in bash; dev servers are fully managed by the workspace.
- DO NOT alter port settings in server configurations or package.json.

## CRITICAL NETWORK & PORT RULES (MANDATORY):
1. FRONTEND API CALLS: For web, use relative paths starting with '/api' (e.g. fetch('/api/items')). For React Native mobile screens, read `process.env.EXPO_PUBLIC_API_URL` directly and surface a clear configuration error if `EXPO_PUBLIC_API_URL` is unset (never fall back to a hardcoded `http://127.0.0.1:5001/api` port that silently fails on physical devices).
   - NEVER hardcode a static port number in URLs. The backend port is dynamically assigned.
2. BACKEND SERVER LISTEN PORT: When creating or editing backend servers:
   - ALWAYS read the port dynamically from environment variables: const PORT = process.env.BACKEND_PORT || process.env.PORT || 5001;
   - ALWAYS listen on that variable: app.listen(PORT, '0.0.0.0', ...);
   - NEVER hardcode a static port number in app.listen().
{{extraTemplateRules}}
