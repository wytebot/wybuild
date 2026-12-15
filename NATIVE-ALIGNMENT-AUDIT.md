# Native feature / permission / integration alignment audit (workflow v60)

Scope: every native feature, Android permission and integration offered by WyBuild, checked layer by layer
(UI catalogue → API validation → workflow guard → build engine → generated manifest → APK permission audit).
`tests/native-alignment.test.mjs` now enforces the cross-layer rules below so they cannot drift again.

## Build engines (what is actually reachable)

| Engine | Selected when | Native surface |
|---|---|---|
| **Capacitor source build** (`wybuild-twa.yml`) | Standard/standalone shell and a `package.json` build script that emits `index.html` | Full `window.WyBuildNative` bridge, 16 opt-in features, auto-wire layer, `WyBuildPermissions`, downloads, media/contacts pickers, share target |
| **Trusted Web Activity** (`wybuild-twa.yml`, Bubblewrap) | `shell === 'twa'` | No `WyBuildNative`. Only TWA-level options: notification delegation, location delegation, Play Billing (Digital Goods), declared permissions |
| **Native web workflow** (`wybuild-native.yml`, own panel) | Native Android panel | Separate 8-feature set: camera, microphone, files, notifications, location, share, haptics, biometrics |
| ~~URL-only WebView shell~~ (`twa-native.py` standalone branch, `WyBuildActivity.java`) | **Never.** Standalone with no buildable source is a hard error ("will not create a standalone APK that simply points at the live website") | Unreachable |

## Defects found and fixed

| # | Finding | Fix |
|---|---|---|
| 1 | The UI showed green-ticked "URL-only native shell features" (keep awake, secure screen, voice, add to calendar, launcher shortcuts, rate app, …) as "in every build". No reachable engine ships them; the Capacitor bridge has no implementation. | Panel replaced by **"Not available in any current build"** with neutral status. Verified-real tools that were in that list (contact picker, photo picker, lifecycle/back events, save files) moved into the Capacitor list. |
| 2 | Workflow guard `capacitorOnly` omitted `downloads` (API and UI had it), so the URL-only path was not guarded for that feature. | Added. |
| 3 | `biometric`, `sharetarget`, `reminders` were not Capacitor-only in the UI, API or workflow. Since standalone is Capacitor-only, they skipped the source-build preflight and failed late (or were described as "URL-shell" features). | Added to all four lists (API, UI, both workflow copies). |
| 4 | UI, Help page and docs said "URL-only sites keep the native-shell fallback / the app loads your live address". The workflow refuses to do that. | Text corrected in `TwaView.tsx`, `HowItWorksView.tsx`, `WYBUILD-CAPACITOR-NATIVE-FEATURES.md`. |
| 5 | Docs contradicted each other: share-target "URL-shell only" vs. implemented in Capacitor; pull-to-refresh/swipe-back "nothing active until your site enables it" vs. auto-enabled since v48/v49. | Corrected. UI label "your site enables them" fixed. |
| 6 | `NATIVE-ANDROID-RELEASE-PIPELINE.md` said the native web shell grants Internet only; `wybuild-native.yml` v5 implements 8 opt-in features. | Corrected, including the geolocation limitation (below). |
| 7 | Stale, drifted duplicates shipped in the archive: `github/` (no leading dot: older workflow, finalizer, bridge, autowire — e.g. missing the share-sheet fix), `pothub-main/`, and a root-level `wybuild-twa.yml`. None are referenced; the API ships `workflow/`. | Removed; the new test fails if they reappear. |
| 8 | Workflow version not bumped for a behaviour change. | `TWA_WORKFLOW_VERSION` 59 → 60 (API, both YAML headers, 2 pinned tests). Content-based stale detection already prompts "Update workflow". |

## Verified aligned (no change needed)

- **Capacitor feature catalogue**: the 16 opt-in IDs are identical in the UI and the API allow-list; each has an implementation anchor in the bridge, finalizer, auto-wire layer or workflow install step (checked by test).
- **Permissions follow selection.** Running the real finalizer on a fixture project: no selection → no permissions; Camera/Location/Mic → exactly `CAMERA`, `ACCESS_FINE/COARSE_LOCATION`, `RECORD_AUDIO`; features add only `POST_NOTIFICATIONS`, `VIBRATE`, `USE_BIOMETRIC`, `ACCESS_NETWORK_STATE`, `com.android.vending.BILLING` as designed. `googleauth`/`push` fail loudly without a matching `google-services.json`, and pass with one.
- **Runtime permissions** are feature-scoped (`WyBuildPermissions.check/request/openSettings`) and reject with `PERMISSION_NOT_DECLARED` instead of prompting for something the build didn't declare.
- **APK permission audit** approves exactly the permissions each feature adds (checked by test), so legitimate features don't produce `UNMAPPED_PACKAGED_PERMISSION` noise.
- **UI permission catalogue** (10 entries) all exist in the quality-gate catalogue.
- **Integration catalogue** (`firebase_auth`, `push_notifications`, `native_camera`, …): the Capacitor-only set is identical in API and UI, and every required plugin is installed by the workflow. `geolocation` and `file_uploads` are plain web helpers and correctly work on any engine.
- **Native web workflow**: UI `Feature` type, API allow-list and YAML agree on all 8 IDs; each selected feature adds its manifest permission and enables its Java bridge method; camera/microphone are wired to standard `getUserMedia` through `onPermissionRequest`, files through `onShowFileChooser`.
- **Helper copies**: `.github/wybuild/*` and `workflow/wybuild/*` are byte-identical; the two workflow copies differ only by the app-URL placeholder.

## Not fixed — needs your decision or a real device/SDK build

1. **Six tools have no native implementation in any engine**: keep screen awake, secure screen (FLAG_SECURE), voice input / read aloud, add to calendar, launcher shortcuts, rate app. They are now labelled honestly. Making them real means a new Capacitor Java plugin generated from `capacitor-finalize.py`. I did not add one because there is no Android SDK or network in this environment to compile it, and a Java error there would break every Capacitor build.
2. **`wybuild-native.yml` does not forward `navigator.geolocation`** (no `onGeolocationPermissionsShowPrompt`); location works only through `WyBuildNative.getLocation()`. Camera and microphone do forward standard web APIs, so this is inconsistent. Documented, not changed (needs Java + runtime-permission flow and an emulator test).
3. **Plugins are installed in every Capacitor build; only manifests are gated.** An unselected plugin's own library manifest could still merge a permission. The APK audit reports that as a warning, not a failure, and there are no `tools:node="remove"` guards. I could not run Gradle/AAPT here, so whether any unselected permission actually leaks is **unverified**. Recommended: run one build with no features selected and read `apk-permissions.txt`; consider promoting `UNMAPPED_PACKAGED_PERMISSION` to an error.
4. **Dead code**: the standalone branch of `twa-native.py`, `WyBuildActivity.java` (74 KB) and `WyBuildReminderReceiver.java` are still shipped to every user repo but are unreachable. Removal changes stale-file detection, so I left it.
5. `server/app.js` imports modules that are not in the archive and has no native-feature code; not audited.

## Not run in this environment

`tsc --noEmit` / `vite build` (no `node_modules`, no network) and any Gradle, emulator or device test. The TSX edits are string/array changes; please run `npm run lint` before merging. All 158 static tests (150 existing + 8 new) and 22 Python tests pass.
