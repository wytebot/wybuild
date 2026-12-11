# Native integrations status

WyBuild's existing native feature catalogue and Capacitor bridge remain opt-in. Existing implemented paths include camera, location, local/push notification plugin entry points, Firebase authentication/messaging setup checks, biometrics, downloads, sharing, clipboard, haptics, device/network information, orientation and custom/deep-link routing. v55 adds a generated `WyBuildPermissions` plugin for feature-scoped check/request and Android app-settings fallback for camera, microphone, precise/approximate location, notifications, Bluetooth, contacts, calendar and granular media permissions.

Provider setup is not inferred as successful from a selected toggle. Firebase requires the exact package in `google-services.json`, provider configuration, signing fingerprints and any required server-side delivery. Play Billing, Play Integrity, App Check, certificate pinning, NFC runtime operations, ML Kit barcode, WorkManager, widgets, foreground recording/playback service, Crashlytics mapping upload, App Links verification upload and other provider-specific flows are not all implemented end-to-end in this release. They must not be advertised as active until their plugin, manifest, bridge, pinned dependency and CI validation are delivered and tested.

## v57

`WyBuildNative.media.pick()` opens the system photo picker without media permissions. Play Billing works only through the Trusted Web Activity shell; the Capacitor and standalone shells have no billing code.
