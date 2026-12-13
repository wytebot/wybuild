# Server error hardening — 2026-12-13

## What changed
- API handler now recognizes transport failures through nested `cause` chains, not only when the outer error is a Node `TypeError`.
- Wrapped upstream network failures return a safe retryable HTTP 502 response with code `UPSTREAM_UNREACHABLE` instead of surfacing the raw `Unexpected server error: fetch failed` text.
- Every API response now carries an `X-Request-Id`; error JSON includes the same `requestId` so a Vercel Function log entry can be correlated without exposing secrets.
- Server logs record a bounded diagnostic message and request ID for unexpected failures.
- Existing Vercel includeFiles setting remains a schema-valid string and existing routes are unchanged.

## Validation
- `node --test tests/*.test.mjs` — 84 tests passed.

## Deployment note
This patch improves error classification and diagnostics; it cannot restore an unavailable Vercel deployment, DNS/network path, or missing provider credentials. After deploying, if the API still returns an error, use its `requestId` to inspect Vercel → Project → Logs → Functions. Verify the production environment has the required GitHub OAuth and Firestore credentials configured; if Firestore quota failover is expected, also configure the Supabase fallback URL, service-role key, and KV RPC schema.
