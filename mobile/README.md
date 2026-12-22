# FireLater mobile

FireLater has native Android and iOS workspace clients. Sign in with your organization, email, password and workspace API origin. **My work** lists the issues, service requests and changes assigned to you. Filter the queue, open a record, read its activity or post a comment when your role permits it. Reloading the app restores the signed-in session.

**Ask FireLater** is available from the queue and record pages. **Summarize my work** reads the current queue directly. In **Provider settings**, choose OpenAI, Claude or OpenRouter, enter a model ID and save your own API key to your workspace. Chat uses the same provider and action permissions as the web app. Review the method, destination and supplied fields before confirming a proposed change. Use the optional web origin to open links returned by the assistant in your browser. The browser uses its own workspace sign-in for those links and private forms.

## Connect to a local workspace

| Where the client runs | Native launcher API | Docker example API |
| --- | --- | --- |
| iOS Simulator | `http://127.0.0.1:3001` | `http://127.0.0.1:3101` |
| Android Emulator | `http://10.0.2.2:3001` | `http://10.0.2.2:3101` |
| Physical phone | Your reachable HTTPS API origin | Your reachable HTTPS API origin |

Enter the published API port for your deployment. To enable browser links, use the matching web origin, for example `http://127.0.0.1:3100` on iOS Simulator or `http://10.0.2.2:3100` on Android Emulator. Both clients accept HTTPS origins. HTTP is available for emulator and loopback development addresses.

The clients keep access and rotating refresh tokens in device-protected storage. iOS uses Keychain items available while the device is unlocked. Android uses a non-exportable Android Keystore key to encrypt the session with AES-GCM. Provider keys go directly to the workspace settings endpoint. Signing out discards the local session. [Apple Keychain services](https://developer.apple.com/documentation/security/keychain-services) · [Android Keystore](https://developer.android.com/privacy-and-security/keystore)

## Android

Use SDK 36, Build Tools 35.0.0 or newer and JDK 17 or 21. The checked-in Gradle wrapper pins and checks the Gradle distribution. The native Java application supports Android 8.0 and newer. [Android build compatibility](https://developer.android.com/build/releases/agp-8-13-0-release-notes) · [Gradle Wrapper](https://docs.gradle.org/current/userguide/gradle_wrapper.html)

Run these commands from `mobile/android`.

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.firelater.workspace/.WorkspaceActivity
```

The test-signed APK runs without an architecture-specific split. The project can also be opened in Android Studio.

## iOS

Open `ios/FireLater.xcodeproj` in Xcode, choose the **FireLater** scheme and select an iPhone or iPad simulator. The SwiftUI app targets iOS 17 and newer. From the repository root, build both the unsigned iPhone IPA and the Simulator archive with the following command. [Running apps in Xcode](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices) · [SwiftUI](https://developer.apple.com/documentation/swiftui/)

```sh
scripts/release/ios.sh .firelater/mobile-artifacts
unzip -oq .firelater/mobile-artifacts/FireLater-iOS-Simulator.zip -d .firelater/mobile-simulator
xcrun simctl install booted .firelater/mobile-simulator/FireLater.app
xcrun simctl launch booted com.firelater.workspace
```

The simulator package runs locally. Installing on a physical iPhone requires signing and provisioning with your Apple team.

With a local test API running, select an available simulator UUID and execute the native login, comment, assistant and session-restoration test. It creates an isolated workspace with a generated account and a single assigned issue.

```sh
xcrun simctl list devices available
TEST_RUNNER_FIRELATER_TEST_API=http://127.0.0.1:3101 xcodebuild \
  -project mobile/ios/FireLater.xcodeproj -scheme FireLater \
  -destination "id=$SIMULATOR_ID" -parallel-testing-enabled NO test
```

The **Native mobile builds** GitHub Actions workflow builds the Android APK, iPhone IPA and iOS Simulator archive. The same build commands run locally.

## Continuous integration

The reusable [mobile workflow](../.github/workflows/mobile.yml) exercises both clients before uploading artifacts. Each job starts a fresh PostgreSQL database, Redis and a compiled API, then applies the production migrations. Linux installs the APK into a hardware-accelerated Android emulator and runs the [Android emulator test](../scripts/lab/android-smoke.py). macOS selects an available iPhone simulator and runs the [XCTest journey](ios/FireLaterUITests/MobileJourney.swift). Both register disposable organizations, post a comment and verify the server retained it, open the assistant and reopen the authenticated app. These checks need no provider key, signing identity or registered phone. [Android emulator action](https://github.com/ReactiveCircus/android-emulator-runner)
