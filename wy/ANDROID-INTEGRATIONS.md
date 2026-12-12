# Native integrations status

WyBuild's existing native feature catalogue and Capacitor bridge remain opt-in. Existing implemented paths include camera, location, local/push notification plugin entry points, Firebase authentication/messaging setup checks, biometrics, downloads, sharing, clipboard, haptics, device/network information, orientation and custom/deep-link routing. v55 adds a generated `WyBuildPermissions` plugin for feature-scoped check/request and Android app-settings fallback for camera, microphone, precise/approximate location, notifications, Bluetooth, contacts, calendar and granular media permissions.

Provider setup is not inferred as successful from a selected toggle. Firebase requires the exact package in `google-services.json`, provider configuration, signing fingerprints and any required server-side delivery. Play Billing, Play Integrity, App Check, certificate pinning, NFC runtime operations, ML Kit barcode, WorkManager, widgets, foreground recording/playback service, Crashlytics mapping upload, App Links verification upload and other provider-specific flows are not all implemented end-to-end in this release. They must not be advertised as active until their plugin, manifest, bridge, pinned dependency and CI validation are delivered and tested.

## v57

`WyBuildNative.media.pick()` opens the system photo picker without media permissions. Play Billing works only through the Trusted Web Activity shell; the Capacitor and standalone shells have no billing code.

## Google Play Billing (native feature `playbilling`)
Capacitor source builds only (the Trusted Web Activity shell has its own `playBilling` Digital Goods option). Tick **Google Play Billing** under native features; the build then installs `@capgo/native-purchases` and declares `com.android.vending.BILLING`. Builds without it do not include the plugin or the permission.

```js
const N = window.WyBuildNative;
await N.playBilling.isSupported();
const { products } = await N.playBilling.products(['coins_100'], 'inapp');   // or 'subs'
const tx = await N.playBilling.purchase('coins_100', { type: 'inapp' });      // subs: { type: 'subs', planId: 'monthly' }
await N.playBilling.restore();
```

- A client-side purchase result is a claim, not proof. Send the purchase token to your server and verify it with the Google Play Developer API before unlocking anything, and acknowledge/consume it there.
- Products must exist in Play Console and the app must be installed from a Play testing or production track (internal testing works) for purchases to complete.
- Use Play Billing for digital goods sold inside the app, as Play policy requires.
