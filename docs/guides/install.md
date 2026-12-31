# Download and install

Start on a [Mac](#macos) or a [Windows test computer](#windows). The desktop installer includes the service that runs your assistant. If you can already chat on your computer, [connect a phone or browser](multi-device.md).

## macOS

Open **About This Mac** from the Apple menu. Check that your Mac has Apple silicon and runs macOS 14 or later.

1. Download the [signed and notarized DMG](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-macos-arm64.dmg) and [check the download](#check-the-download).
2. Open the DMG and drag **hi harness** into **Applications**.
3. Eject the disk image, open **hi harness** from Applications, and [start a chat](#get-a-first-reply).

## Windows

**Windows 11 x64 test devices only.** This build uses the self-signed `HH Desktop Local Test` certificate.

1. Download the [test EXE](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-windows-x64-TEST.exe), [check the download](#check-the-download), and run it.
2. If Setup asks for administrator approval, review the certificate prompt. Approving adds the certificate to **Trusted People** for all users on this computer. Other packages signed with it will also be trusted. Cancel if you cannot accept that change.
3. Open **hi harness** when installation finishes.

## Get a first reply

When hi harness asks what to call you, enter a nickname and click **Next** to try it on this computer. To continue on a phone or browser, choose **Sign in or register with email**.

![First launch shows nickname and tone settings, with the email sign-in option above Next.](../assets/install/example.png)

1. Under **Choose a chat runtime**, select a harness that shows a model name or **Available**, then click **Next**. If none are available, follow the sign-in prompt or [set up a runtime and model](runtime-model.md).
2. You can skip **Permissions and connections** for your first chat. In **Model setup**, select a **Main Chat model** and click **Finish setup**.
3. In **Main Chat**, ask “What can you help me track?” Once you get a reply, [try tracking a goal](first-goal.md). If you [get no reply](../troubleshooting/no-reply.md), check that the model is available.

## Android

The APK supports Android 7.0 or later on ARM64, ARMv7, and x86_64 devices.

1. [Download the Android APK](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-android.apk) and [check the download](#check-the-download).
2. Open the APK on your phone. If prompted, allow the app opening the file to install it. Turn that permission off again afterward.
3. [Generate a pairing code](multi-device.md) on your computer. Open hi harness on your phone, tap **Scan to sign in**, and scan the code on the computer.

![Android sign-in options include Scan to sign in, Photos, and Paste link.](../assets/install/android-en.png)

## iOS

1. Install TestFlight on your iPhone. [Join the hi harness beta](https://testflight.apple.com/join/NKF5XE3n) and install hi harness in TestFlight.
2. On your computer, open **Settings → Multi-device** and [pair your iPhone](multi-device.md) over Direct or Relay Hub. Keep the computer online and awake while it runs your tasks.

A Relay Hub invitation is only for relay access. You can pair over Direct without one.

## Web

Open [hi harness Web](https://web.hi-harness.com/) and [pair your browser](multi-device.md#web) with your computer. There’s nothing to install.

To run your assistant on another computer, you can [set up the Runtime Service separately](../developers/source-dev.md#build-and-start-the-runtime-service).

## Check the download

Find the installer filename in [SHA256SUMS.txt](https://github.com/hi-harness/hi-harness/releases/latest/download/SHA256SUMS.txt). For older versions, use the file attached to that release.

- **Mac** — Open Terminal, type `shasum -a 256` followed by a space, drag the file into the window, and press Return.
- **Windows** — Open PowerShell, type `Get-FileHash -Algorithm SHA256` followed by a space and the file path in quotes, then press Enter.
- **Android** — You can check the APK on a Mac or Windows computer before transferring it to your phone.

Open the installer only if the SHA-256 value matches the one next to its filename. You can ignore differences in letter case.
