# Connect devices with Direct or Relay Hub

Choose [Direct](#direct) if your phone or [browser](#web) can reach the computer running hi harness. If your network has no direct route to that computer, choose [Relay Hub](#relay-hub).

![Direct connects to your computer at a local or public address. Relay Hub forwards encrypted messages between devices.](../assets/multi-device/routes-en.svg)

Your computer still runs the assistant. Keep it awake and online with hi harness running.

On your computer, open **Settings → Multi-device**. If you started with just a nickname, click **Sign in or create account**. To keep your chats, select **Move guest data on this device to this email account** if that email has no data on this computer yet.

## Direct

On your computer, turn on **Encrypted Direct** and wait for **Listening**. Choose an address your phone can reach. The devices don’t have to share a Wi-Fi network.

- **Local network** — Leave the public URL blank and choose your computer’s local address under **Pairing address**.
- **Public HTTPS address** — If your Runtime already has one, Direct also works over mobile data. Expand **Public URL, port and certificate**, enter the public URL, check that the certificate matches, and click **Save Direct settings**. Select that URL under **Pairing address**.

Click **Show QR code**. Open hi harness on your phone, tap **Scan to sign in**, and scan the Direct code. Open **Main chat** to see your conversation. If you change the address, generate and scan a new code.

![Encrypted Direct shows a local pairing address, with public URL and certificate settings below.](../assets/multi-device/direct-en.png)

_On Android, the pairing code is usually all you need. The QR code under Install self-signed root certificate only downloads a certificate._

## Relay Hub

If your home computer only has a local address, the Hub can forward encrypted messages while you’re away. You can leave your router settings as they are.

1. [Request official Hub access](https://apply.hi-harness.com/) with your email address. An administrator will send you a **Host Token** if approved. Skip this step if you already have one.
2. Under **Hub relay** on your computer, expand **Hub URL and Host Token**. Enter `https://hub.hi-harness.com` for the official Hub and paste the full token. For a [self-hosted Hub](https://github.com/hi-harness/hi-harness/blob/main/apps/hub/README.md), use the URL and token from its operator.
3. Click **Save Hub settings** and turn on **Encrypted Hub relay**. Wait for **Connected**, then click **Show QR code** on that row.
4. On your phone, tap **Scan to sign in** and scan the Hub code. To check that it works away from home, switch to mobile data and open Main chat.

![The expanded Hub relay settings show the Hub URL field above the Host Token field.](../assets/multi-device/hub-en.png)

_Enter the Host Token only on your computer. Keep the token, pairing codes, and pairing links private._

## Web

Open [hi harness Web](https://web.hi-harness.com/). Check that the address is `https://web.hi-harness.com/` before pairing.

1. On your computer, follow the [Direct](#direct) or [Relay Hub](#relay-hub) steps to generate a fresh pairing code for this browser.
2. Click **Copy pairing link**, paste it into **Pairing link** on the Web page, and click **Pair & Connect**. You can also choose **Scan QR code**, allow camera access, and scan the code.

![The Web client shows Scan QR code, a Pairing link field, and Pair & Connect.](../assets/multi-device/web-en.png)

## Connection help

- **Can’t scan?** Click **Copy pairing link** on your computer and tap **Paste link** on your phone. Each code works once. Generating a new one invalidates the previous code.
- **Disconnected after switching networks?** Your saved address may be unreachable. Pair again with a reachable public address or use Hub. If you’ve already paired with Hub, tap **Switch to Hub** when Direct fails.
- **Hub keeps reconnecting?** Check the URL and token. Leave off `/admin` and re-enter the token after changing the URL.
- **Direct works on your phone but fails in a browser?** Ask the administrator to check that the browser trusts the certificate and add `https://web.hi-harness.com` to `gateway.allowedOrigins`.
- **Lost a phone or stopped using a browser?** On your computer, open **Settings → Multi-device → Authorized devices**. Click **Revoke** and confirm for each entry belonging to that device.

## Advanced settings

For [public Direct access](../developers/source-dev.md#pair-a-device-with-direct-or-hub), expose only the Direct port. Never forward the management port. If an iPhone reports an untrusted certificate, [check the fingerprint](../developers/source-dev.md#trust-an-automatic-direct-certificate-on-iphone). Stop if it differs or you cannot verify it.
