# WyBuild Native Android web runtime

The Native Android workflow packages the repository's production web output into an Android application. It does not translate JavaScript/HTML into native Compose screens. The app runs in Android System WebView with hardware acceleration and local app assets.

## Web engine targets

The runtime enables JavaScript, DOM storage, IndexedDB/database storage, hardware acceleration, media playback, WebGL-capable rendering, WebAssembly, Canvas and Web Workers as supported by the installed Android System WebView and GPU. Frameworks/engines that export a browser build (React, Vue, Angular, Vite, Phaser, Three.js, Babylon.js, and browser exports from Godot/Unity) can be packaged when their output is static and self-contained. Audio/video codecs, WebGPU, WebCodecs, Web MIDI, gamepad and other newer APIs vary by Android version, WebView version, OEM and hardware; they are not guaranteed by the packaging workflow.

Server-side routes, SSR, Next.js API routes and server middleware are not bundled. Use a static export or retain a remote backend.

## Generated native bridge

The build compiles only the selected Android integrations into the manifest and Java activity. Android runtime permissions are requested at the point the associated feature is used. The app's bundled page receives `window.wybuildNative`:

```js
// Feature presence
window.wybuildNative.has('camera');

// System Sharesheet
window.wybuildNative.share('Title', 'Share text', 'https://example.com');

// Native notification (POST_NOTIFICATIONS prompt is handled by Android)
await window.wybuildNative.notify('Finished', 'Your export is ready');

// Haptics
window.wybuildNative.vibrate(40);

// Standard HTML file inputs open the native Android document/media chooser:
// <input type="file" accept="image/*" />
// The browser File object can be read using the normal File/Blob APIs.

// Native location and biometric prompt return values through Promises
const location = await window.wybuildNative.getLocation(); // "latitude,longitude", or a status string
const auth = await window.wybuildNative.authenticate(); // success / unavailable / error:...

// Device/runtime metadata
const info = window.wybuildNative.getInfo();
```

`getUserMedia` camera/microphone requests are mediated by Android's WebChromeClient and Android runtime permissions when those features are selected. File input elements use the Android document chooser. Selected files are delivered through the standard browser File API after the native Android chooser returns; applications should not assume unrestricted filesystem paths.

## Security and store review

Only local bundled `https://appassets.androidplatform.net` content executes inside the WebView. External HTTP(S) navigation is handed to Android outside the app; mixed content, file URL access, JavaScript popups and multiple windows are disabled. The JavaScript bridge is intended only for the trusted locally bundled application. Selected permissions are included in the manifest; unselected permissions are omitted. Store acceptance is never guaranteed: the app must provide meaningful functionality, disclose data use, and comply with the target store's current policies.
