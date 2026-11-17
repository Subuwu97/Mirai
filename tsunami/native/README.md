# Tsunami native apps (desktop and iOS)

This Tauri 2 app packages the existing Tsunami web client in an installable native desktop or iOS app. It asks for the address of a user's self-hosted Tsunami server, then navigates the same WebView directly to that origin. Mirai Account sign-in and cookies therefore stay with the selected server. It does not embed server credentials or grant the remote page native plugin permissions.

The interface and playback features come from the current Tsunami web app. This is a native app package and system WebView host, not a separate native rewrite of Tsunami's screens.

## Targets

- Windows, macOS, and Linux desktop via Tauri 2.
- iOS via Tauri 2 and Xcode.
- Android phones and Google TV use the separate project in [../android](../android/README.md).

## Build prerequisites

Install Rust and the Tauri 2 prerequisites for your operating system, plus Node.js only if you later add frontend build tooling. iOS builds require macOS, Xcode, and the iOS toolchain. Linux requires the WebKitGTK development packages described in the Tauri prerequisites.

From this directory:

```sh
cargo install tauri-cli --version "^2"
cargo tauri icon icons/tsunami.png
cargo tauri dev
cargo tauri build
```

For iOS, on a Mac with Xcode:

```sh
cargo tauri ios init
cargo tauri ios dev
cargo tauri ios build
```

The iOS bundle identifier is `net.mirai.tsunami`; configure an Apple development team in Xcode before installing on a device or distributing.

## Server and transport

Use the exact Tsunami URL printed by the Mirai server setup, including its scheme and port. HTTPS is recommended. On first use, the app warns before connecting to HTTP because sign-in and media traffic are not encrypted. If the server uses Mirai's private certificate authority, install and trust that CA on the device first.

On iOS, Apple's App Transport Security may block a self-hosted plain-HTTP address. For development on a trusted LAN, configure a narrow ATS exception for the server host in the generated iOS app's `Info.plist`; do not enable arbitrary insecure loads for a public release. HTTPS avoids this exception.

## Mirai suite domains

For this server, the expected HTTPS addresses are:

- Mirai Account: `https://accounts.hy-rain.net`
- Tsunami: `https://tsunami.hy-rain.net`
- Hikari: `https://hikari.hy-rain.net`
- SoraLab: `https://soralab.hy-rain.net`

The Mirai suite setup script already configures these addresses and the app-to-app settings when the Hikari and SoraLab repositories are installed beside Mirai. On the server, run this from the Mirai suite folder:

```sh
npm run setup -- --domain hy-rain.net
```

This writes the OIDC client URLs, secure-cookie and proxy settings, Hikari's SoraLab URL, SoraLab's Hikari origin allowlist, and a Caddy configuration for the installed apps. If you use the suite's Caddy service, rerun the service installer after setup so it loads the generated HTTPS routes. If another reverse proxy serves HTTPS, route these hostnames to the local app ports: Account 4000, Tsunami 4100, Mail 4200, Cloud 4300, Photos 4400, Calendar 4500, Contacts 4600, Hikari 4700, and SoraLab 4800; then restart the Mirai suite service to reload its environment.

Create A or AAAA records for each hostname that points to this server. The TLS certificate must cover all four names, and HTTPS must reach the reverse proxy. A certificate and route for Tsunami alone will not cover Account sign-in, Hikari, or SoraLab.

## Scope and release checklist

The app starts on a bundled server setup screen prefilled with the hosted Tsunami address. The user can connect immediately, change the address, and save it for later launches. To switch servers, clear the app's site data or reinstall for now. Remote Tsunami content receives no Tauri IPC capabilities.

Before release, maintainers still need to build and sign each target, set up Apple provisioning, test OIDC/passkeys and media playback against real self-hosted servers, verify iOS ATS/certificate behavior, and provide platform store metadata. Builds are not run as part of this change.
