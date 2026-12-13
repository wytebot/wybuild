# Server error hardening — 2026-12-13

## What changed
- API handler recognizes transport failures through nested `cause` chains and returns a safe retryable 502 with a request ID.
- Every API response carries `X-Request-Id`; error JSON includes the same ID for Vercel Function log correlation.
- Firestore remains the primary KV store. Supabase is used only after Firestore quota/resource-exhaustion errors.
- Supabase fallback configuration is validated before requests: malformed URLs, non-HTTPS URLs and common placeholder hostnames are rejected with a specific configuration error.
- Supabase `ENOTFOUND` is now reported as `STORAGE_DNS_FAILED` with the resolved hostname and precise Vercel/Supabase setup instructions. `EAI_AGAIN` is reported separately as a temporary DNS failure. Credentials are never logged or returned.
- DNS failures are not pointlessly retried three times; this avoids delaying the build request when the configured hostname cannot resolve.
- Existing Vercel `includeFiles` remains a schema-valid string; existing build and routing behavior is preserved.

## Required production configuration
If Firestore quota failover is expected, configure these in Vercel → Project → Settings → Environment Variables (Production):
- `SUPABASE_URL`: exact HTTPS Project URL copied from Supabase → Project Settings → API (not the dashboard URL and not `https://YOUR-PROJECT.supabase.co`).
- `SUPABASE_SERVICE_ROLE_KEY`: the server-only service-role key for that same Supabase project. Never prefix it with `VITE_` or `NEXT_PUBLIC_`.
- Apply `supabase/schema.sql` to that same Supabase project so the `wb_kv_*` and `wb_set_*` RPC functions exist.
- Keep `FIREBASE_SERVICE_ACCOUNT_JSON` valid for the primary Firestore store.

Redeploy Vercel after changing Production environment variables. Do not press Build repeatedly while storage is unavailable: build reservations and tickets cannot be safely written until a storage provider is reachable.

## Important limitation
Code cannot repair a typo, deleted Supabase project, unavailable DNS resolver, or missing Vercel environment variable. The live production values are not accessible from this source archive. The new error identifies the exact hostname and distinguishes bad configuration from temporary DNS trouble without exposing secrets.

## Validation
- `node --check lib/kv.js`
- `node --test tests/*.test.mjs`
