# Android permissions and feature review

WyBuild keeps permission selection explicit. Source scanning proposes likely permissions but does not silently add them. The generated `android-quality-report.json` records selected permissions, source-detected suggestions, and catalogue metadata (SDK bounds, runtime/install-time classification, associated feature and Play policy note).

The current scanner recognizes microphone/audio capture, camera use, geolocation, notifications, Bluetooth connect/scan, contacts, calendar and granular Android 13 media access. It intentionally does not infer background location, exact alarms or broad storage access from generic source text. Review each suggestion against the actual user-facing feature and Play policy before selecting it.

The Capacitor bridge exposes feature-scoped permission checks/requests for the existing camera, geolocation, notifications and push plugins. Other catalogue entries require a matching native plugin/API implementation before they should be selected. Hardware uses-features remain optional where the finalizer declares them. Never request unrelated permissions at startup.

The generated `WyBuildPermissions` Capacitor plugin exposes `check({feature})`, `request({feature})`, and `openSettings()`. Runtime prompts are feature-scoped and are not requested during startup. Supported runtime aliases include camera, microphone, precise/approximate location, notifications/push, Bluetooth connect/scan, contacts, calendar and Android 13 granular media access. Install-time permissions and special app-access permissions (for example exact alarms) are not runtime-requestable through this bridge.
