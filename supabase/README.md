# HuggingMind Supabase Setup & Scoped PAT Guide (Phase 3.1)

## Security Rules
- **NEVER** paste access tokens, database passwords, or secret keys into chat or commit `.env` to Git (`.env` is gitignored via `.gitignore`).
- **NEVER** place `SUPABASE_SECRET_KEY`, `SUPABASE_DB_URL`, or `SUPABASE_ACCESS_TOKEN` in any `VITE_*` variable.

## Exact Scoped Personal Access Token Permissions (Supabase Dashboard UI)
Go to `https://supabase.com/dashboard/account/tokens` → **Generate new token (beta)**, scope to your target organization only, and select these exact permissions:

- **Organizations**: `Read`
- **Organization Projects**: `Read-write`
- **Project Settings**: `Read-write`
- **Auth Config**: `Read-write`
- **API Keys**: `Read`
- **API Key Secrets**: `Read`
- **Database Migrations**: `Read-write`
- **Storage**: `Read`

*(You can revoke/delete this token as soon as `npm run supabase:bootstrap` finishes.)*

## Automated Provisioning & Verification
1. Put your token locally in `.env` (file permissions `0600`):
   ```env
   SUPABASE_ACCESS_TOKEN=sbp_...
   APP_BASE_URL=https://ais-dev-cyg7ment4sgtc2msudlndk-899937532908.europe-west2.run.app
   ```
2. Optional permission pre-check (makes zero changes):
   ```bash
   npm run supabase:bootstrap -- --check-only
   ```
3. Run provisioning, migrations, and end-to-end live verification:
   ```bash
   npm run supabase:bootstrap && npm run supabase:verify
   ```
