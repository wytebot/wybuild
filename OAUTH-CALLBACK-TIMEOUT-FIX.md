# GitHub OAuth callback timeout hardening

The OAuth callback previously waited on several external operations without a complete end-to-end time budget: the shared KV replay claim, GitHub's OAuth token exchange, the GitHub `/user` profile request, and (for native apps) the secure one-time handoff write.

This update bounds the replay-claim and native handoff storage steps, applies a 10-second abort timeout to GitHub's OAuth token exchange, and includes the `/user` profile lookup in the existing bounded GitHub request path. It returns a specific OAuth error instead of allowing a hung dependency to consume the full Vercel invocation window and produce a generic 504 page.

The native app handoff still requires a working shared KV backend. This change does not bypass PKCE, expose GitHub tokens in deep links, or claim that a broken Supabase/Firestore configuration is repaired. If storage is unavailable, the callback fails quickly with a diagnosable error; restore the configured KV provider and retry with a fresh GitHub authorization.

The GitHub OAuth App callback URL must remain `https://wybuild-black.vercel.app/api/auth/callback` for the production deployment, and `APP_URL` / `WB_APP_URL` must use the matching canonical origin.
