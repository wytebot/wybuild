# Native build-finished notifications

WyBuild sends a Firebase Cloud Messaging (FCM) push from the final `always()` step of the installed GitHub Actions workflow. The callback is authenticated with the same one-time build ticket used to authorize the run; it does not depend on a separately configured GitHub repository webhook. The notification is sent for successful, failed, and cancelled builds. Tapping it opens the matching WyBuild build record, scrolling to artifacts on success or logs on failure/cancellation.

## Required Firebase setup

FCM requires a Firebase Android app for the exact package ID used by the WyBuild APK. For the current WyBuild package (`app.wybuildblack.vercel`):

1. In the Firebase project, add an Android app whose package name is exactly `app.wybuildblack.vercel`, and download its `google-services.json`.
2. Base64-encode that file and add it to the WyBuild GitHub repository Actions secrets as `GOOGLE_SERVICES_JSON_BASE64`. Alternatively, commit the matching file at the repository root or one of the supported Android config paths. The workflow enables the `push` native feature for the WyBuild package only when this Firebase Android config is present.
3. In the same Firebase project, create a service account with Firebase Cloud Messaging send permission. Add the service-account JSON to the WyBuild Vercel project's environment as `FIREBASE_SERVICE_ACCOUNT_JSON` (raw JSON or base64-encoded JSON), then redeploy the API.
4. Ensure `APP_URL` on the WyBuild server points to `https://wybuild-black.vercel.app` (or leave it unset to use that default).
5. Reinstall/update the WyBuild Android workflow (v58) and build/install a fresh APK. Open it while signed in and allow Android notifications when prompted.

The Android app configuration and server service account must belong to the same Firebase project. A server credential alone cannot register an Android device, and `google-services.json` alone cannot send pushes from the server. Android 13+ users must grant the notification permission. If permission is denied or Firebase setup is absent, builds still finish normally; the workflow logs a warning rather than failing the APK build.

## Delivery and navigation

The workflow posts `{ticket, repo, runId, runAttempt, conclusion, token}` to `/api/build/notify`. The API validates the one-time ticket and confirms the exact active GitHub workflow run with its short-lived Actions token, deduplicates retries, sends to that user's registered device tokens, and removes invalid tokens. Notification data contains only the internal WyBuild route and run identifiers. The app attaches its notification-tap listener before authentication completes, then routes to the matching build log after the saved GitHub session and build history load.
