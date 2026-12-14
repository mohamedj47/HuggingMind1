# HuggingMind — Supabase Custom SMTP (Resend) Preparation Guide

Supabase's built-in mailer is strictly rate-limited (typically **2 emails per hour**), which triggers `over_email_send_rate_limit` (`HTTP 429`) during signup, confirmation resends, and password recovery tests.

This repository is prepared to switch Supabase project `kkjsacxhdliizgxqovks` to **Resend Custom SMTP** cleanly without putting any secrets in Frontend code (`VITE_*`) or Git.

---

## 1. Prerequisites in Resend
1. Sign in to [Resend](https://resend.com).
2. Add and verify your sending domain (configure the **SPF** and **DKIM** DNS records shown by Resend).
3. Generate an API key in Resend with sending permissions (`re_...`).

---

## 2. Store Credentials Strictly in Server Secrets
Add these environment variables in your secure runtime **Secrets** settings (never commit them to `.env`, Git, or Frontend `VITE_*` variables):

- `RESEND_API_KEY` — Your Resend API key (or `SMTP_PASS`)
- `SMTP_SENDER_EMAIL` — Verified sender address on your Resend domain (e.g. `no-reply@your-verified-domain.com`)
- Optional overrides (defaults already provided in `server.ts`):
  - `SMTP_HOST=smtp.resend.com`
  - `SMTP_PORT=465`
  - `SMTP_USER=resend`
  - `SMTP_SENDER_NAME=HuggingMind`
  - `SMTP_MAX_FREQUENCY=60`

---

## 3. Code Readiness in This Project
- `server.ts` exports `getResendSmtpReadiness()` and `buildSupabaseResendSmtpAuthPatch()` to validate readiness from `process.env` and construct the `PATCH /v1/projects/kkjsacxhdliizgxqovks/config/auth` payload (`smtp_admin_email`, `smtp_host`, `smtp_port`, `smtp_user`, `smtp_pass`, `smtp_sender_name`, `smtp_max_frequency`).
- `GET /api/supabase/health` exposes non-secret SMTP readiness booleans (`smtp.configured`, `smtp.provider`, `smtp.missingSecretKeys`).
- **No live Supabase Auth settings were modified yet** — awaiting your Secrets setup and explicit approval before applying Custom SMTP and running a live email delivery test.

---

## 4. Client-Side Anti-Rate-Limit Safeguards Already Active
- Synchronous in-flight request locks (`signupInFlightRef`, `resendInFlightRef`, `resetInFlightRef`) prevent double-clicks or duplicate submissions.
- Persistent per-action cooldowns (`60s` after successful email dispatch, `120s` or server-specified interval on `over_email_send_rate_limit`) prevent repeated rapid calls and never auto-retry failed requests.
- Clear bilingual (Arabic + English) error alerts and a live 1-second countdown timer appear in `SignupPage.tsx`, `LoginPage.tsx`, and `ForgotPasswordPage.tsx`.
