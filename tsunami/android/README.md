# Tsunami for Android and Google TV

This is the first native client shell for Tsunami. It runs the existing Tsunami web client inside Android WebView, so sign-in, channel browsing, subscriptions, Shorts, upload, and playback continue to use the same server and Mirai Account session.

The single APK can be installed on Android phones/tablets and Google TV. The launcher declares both the standard Android launcher and the Leanback TV launcher. On TV, use the remote's D-pad and Select to move through the web app. The shell adds a visible focus ring and keeps playback in the hardware-accelerated WebView.

## Connect to a Tsunami server

On first launch, enter the full server URL, such as `https://tsunami.example.com`. The app remembers it on this device. If a home server only uses HTTP, enter `http://<server-ip>:4100`; the app explains the risk before connecting. Use HTTPS for connections outside a trusted home network.

For HTTPS on a Mirai home network, install the Mirai CA certificate on Android first. Android's user-added CA store is trusted by this client. A custom domain with a publicly trusted certificate needs no extra certificate setup.

## Build

Open this directory in Android Studio, sync the Gradle project, and build the `app` debug variant. The project uses Android Gradle Plugin 9.3.2, Gradle 9.5.0 or newer, Java 17, and Android SDK 36.

A Gradle wrapper is not checked in yet. From this directory with Gradle 9.5.0 or newer installed, run `gradle wrapper --gradle-version 9.5.0` once, then use `./gradlew :app:assembleDebug` (Windows: `gradlew.bat :app:assembleDebug`).

## Current scope

- Android phone, tablet, and Google TV launch support in one app package.
- Per-device Tsunami server URL.
- Existing web sign-in and server-side session cookies.
- D-pad, keyboard, back navigation, video fullscreen, and upload file picker bridge.
- No native account credentials are stored by the app; the existing Tsunami web client owns sign-in.

This is a development preview. TV focus flow and playback still need hands-on checks with physical Google TV devices, and the Google Play listing assets and release signing need to be prepared before publishing.
