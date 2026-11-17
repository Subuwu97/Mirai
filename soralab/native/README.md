# SoraLab apps

Native app shells for Android, Google TV, Windows, macOS, Linux, and iOS. The clients open the existing SoraLab web app on your self-hosted Mirai server and remember the selected URL. Default: `https://soralab.hy-rain.net`.

Android debug APK:

```sh
gradle -p android assembleDebug --no-daemon
```

Install from `android/app/build/outputs/apk/debug/app-debug.apk`. This debug APK is for sideloading. Android includes a Leanback launcher entry for Google TV. Hikari asks for camera/microphone permissions when the Hikari site requests them.

Desktop apps (Rust + Tauri 2):

```sh
cd native
cargo install tauri-cli --version "^2"
tauri icon icons/soralab.svg --output icons
tauri build
```

iOS requires macOS, Xcode, and Apple signing/provisioning.