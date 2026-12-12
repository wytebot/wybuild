# GitHub OAuth callback replay protection

WyBuild's GitHub authorization code is single-use. Replayed callback URLs can cause GitHub to reject the second token exchange with `The code passed is incorrect or expired.`

The API now atomically claims each callback code in the shared KV store before exchanging it with GitHub. The storage key contains only a SHA-256 digest of the code, and the claim expires after ten minutes. Duplicate native callbacks show a safe retry instruction; duplicate browser callbacks return to the app instead of consuming the GitHub code again.

This protects against duplicate/replayed callbacks. It does not correct an OAuth app configuration mismatch. The GitHub OAuth App callback URL must exactly match:

`https://wybuild-black.vercel.app/api/auth/callback`

The production `APP_URL` (or `WB_APP_URL`) must be `https://wybuild-black.vercel.app` unless the deployment intentionally uses a different canonical domain. Start a fresh sign-in after deployment; previously issued authorization codes cannot be reused.
