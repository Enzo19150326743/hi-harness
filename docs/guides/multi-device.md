# Connect devices with Direct or Relay Hub

Choose [Direct](#direct) if your phone or [browser](#web) can reach the computer running hi harness. If your network has no direct route to that computer, choose [Relay Hub](#relay-hub).

![Direct connects to your computer at a local or public address. Relay Hub forwards encrypted messages between devices.](../assets/multi-device/routes-en.svg)

Your computer still runs the assistant. Keep it awake and online with hi harness running.

On your computer, open **Settings → Multi-device**. If you started with just a nickname, click **Sign in or create account**. To keep your chats, select **Move guest data on this device to this email account** if that email has no data on this computer yet.

On macOS, the desktop app asks you to authenticate when adding a device, switching a connection on or off, or opening its settings. Authentication lasts five minutes and ends when the screen locks or sleeps, or when the app quits. You can view, rename and revoke devices without this check.

## Direct

Turn on **Local network (Direct)** and wait for **Listening**. Click **Add new device** at the top and select **Local network (Direct)**. The button stays disabled until Direct or Hub is ready to issue a code.

- **Local network** — Leave the public URL blank. If several addresses are available, choose one your phone can reach under **Pairing address** below the code.
- **Public HTTPS address** — Click **Configure** beside Direct, enter the public URL, check that the certificate matches, and click **Save Direct settings**. Choose the public address in **Add new device**. This lets you connect over mobile data.

Open hi harness on your phone, tap **Scan to sign in**, and scan the code. When the desktop shows **Device connected** and your device name, click **Done**. Changing the address generates a new code.

![Direct is on. Add new device opens the pairing dialog.](../assets/multi-device/direct-en.png)

_On Android, the pairing code is usually all you need. The QR code under Install self-signed root certificate in Direct settings only downloads a certificate._

## Relay Hub

If your home computer only has a local address, the Hub can forward encrypted messages while you’re away. You can leave your router settings as they are.

1. [Request official Hub access](https://apply.hi-harness.com/) with your email address. An administrator will send you a **Host Token** if approved. Skip this step if you already have one.
2. Click **Configure** beside **Remote relay (Hub)**. Enter `https://hub.hi-harness.com` for the official Hub and paste the full token. For a [self-hosted Hub](https://github.com/hi-harness/hi-harness/blob/main/apps/hub/README.md), use the URL and token from its operator.
3. For the first setup, click **Save and enable**. Wait for **Connected**, click **Add new device** and choose **Remote (Hub)**. If you opened settings from the pairing dialog, it reopens automatically.
4. On your phone, tap **Scan to sign in** and scan the Hub code. To check that it works away from home, switch to mobile data and open Main chat.

![Hub settings show the URL, Host Token and Save and enable button.](../assets/multi-device/hub-en.png)

_Enter the Host Token only on your computer. Keep the token, pairing codes, and pairing links private._

## iPhone notifications

After [installing the beta](install.md#ios), pair your iPhone over an encrypted Direct or Relay Hub connection. Allow notifications in iOS. On your iPhone, open **Settings → Notifications** to choose which alerts to receive. On a Mac, check **Settings → Multi-device → Mobile notifications** and the bell next to your iPhone.

You can get alerts for unread messages initiated by hi bot, goal updates, and new to-dos assigned to you. Tap an alert to open the conversation, update, or task. Regular chat replies do not trigger push notifications.

The Mac app comes with push notifications configured. If you run the Runtime Service separately, [set up iPhone notifications](../developers/source-dev.md#set-up-iphone-notifications) first.

## Web

Open [hi harness Web](https://web.hi-harness.com/). Check that the address is `https://web.hi-harness.com/` before pairing.

1. On your computer, follow the [Direct](#direct) or [Relay Hub](#relay-hub) steps to generate a fresh pairing code for this browser.
2. Click **Copy pairing link**, paste it into **Pairing link** on the Web page, and click **Pair & Connect**. You can also choose **Scan QR code**, allow camera access, and scan the code.

![The Web client shows Scan QR code, a Pairing link field, and Pair & Connect.](../assets/multi-device/web-en.png)

## Read code in a reply

On your phone or in the web client, turn on **Wrap lines** above a code block to read long lines without scrolling sideways. Turn it off to see the original line layout. Copying the block preserves its indentation and line breaks in either view.

Common languages such as Python, TypeScript and PowerShell are highlighted when the reply labels the code block. Untagged, unfamiliar or especially large blocks stay in plain text.

## Connection help

- **Can’t scan?** Click **Copy pairing link** on your computer and tap **Paste link** on your phone. Each code works once. Clicking the refresh icon replaces the current code.
- **Want to hide the code?** The **×** closes the dialog. To invalidate the code immediately, click the trash icon next to the copy button.
- **Disconnected after switching networks?** Your saved address may be unreachable. Pair again with a reachable public address or use Hub. If you’ve already paired with Hub, tap **Switch to Hub** when Direct fails.
- **Hub keeps reconnecting?** Check the URL and token. Leave off `/admin` and re-enter the token after changing the URL.
- **Direct works on your phone but fails in a browser?** Ask the administrator to check that the browser trusts the certificate and add `https://web.hi-harness.com` to `gateway.allowedOrigins`.
- **Lost a phone or stopped using a browser?** On your computer, open **Settings → Multi-device → Connected devices**. Click the trash icon on the device row, check its name and click **Revoke access** for each matching entry.

## Advanced settings

For [public Direct access](../developers/source-dev.md#pair-a-device-with-direct-or-hub), expose only the Direct port. Never forward the management port. If an iPhone reports an untrusted certificate, [check the fingerprint](../developers/source-dev.md#trust-an-automatic-direct-certificate-on-iphone). Stop if it differs or you cannot verify it.
