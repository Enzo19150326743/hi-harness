# 下载和安装

先在 [Mac](#macos) 或 [Windows 测试电脑](#windows)上安装小嗨（hi harness）。桌面版自带运行服务。电脑上已经能聊天了？可以直接[连接手机或浏览器](multi-device.md)。

## macOS

点苹果菜单里的「关于本机」，确认是 Apple 芯片，系统为 macOS 14 或更高版本。

1. 下载[已签名并公证的 DMG](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-macos-arm64.dmg)，[核对安装包](#check-the-download)。
2. 打开 DMG，把 **hi harness** 拖到「应用程序」文件夹。
3. 推出磁盘映像，从「应用程序」打开 **hi harness**，按下方步骤[开始聊天](#get-a-first-reply)。

## Windows

**仅限 Windows 11 x64 测试设备。** 测试版使用自签名证书 `HH Desktop Local Test`。

1. 下载[测试版 EXE](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-windows-x64-TEST.exe)，[核对安装包](#check-the-download)后运行。
2. 如果安装程序请求管理员权限，请先看清证书提示。批准后，证书会加入本机所有用户的「受信任的人」证书库，其他用它签名的软件包也会受信任。无法接受这项变更时，请取消安装。
3. 安装完成后打开 **hi harness**。

## 收到第一条回复

第一次打开时，小嗨会问怎么称呼你。只在电脑上试用，填好昵称就能点 **下一步**。想用手机或浏览器接着聊，点 **使用邮箱登录或注册**。

![小嗨首次启动时的昵称和语气设置。邮箱登录入口在「下一步」上方。](../../assets/install/example-zh.png)

1. 在 **选择主聊 Runtime** 这一步，选择显示模型名称或 **可用** 的 Harness，点 **下一步**。如果还没有可用的选项，先按提示登录或[配置运行时和模型](runtime-model.md)。
2. 只想先聊几句，可以跳过 **权限与连接器**。在 **模型配置** 中选好 **主聊模型**，点 **保存并进入**。
3. 打开 **主聊**，发一句「你能帮我跟进哪些事？」。收到回复后，可以[试着跟进一个目标](first-goal.md)。如果[没有回复](../troubleshooting/no-reply.md)，先检查模型是否可用。

## Android

支持 Android 7.0 及以上的 ARM64、ARMv7 和 x86_64 设备。

1. [下载 Android 安装包（APK）](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-android.apk)，并[核对安装包](#check-the-download)。
2. 在手机上打开 APK。如果系统提示，只给打开文件的应用临时安装权限，装好后关闭这项权限。
3. 在电脑上[生成配对码](multi-device.md)。打开手机上的小嗨，点 **扫码登录**，对准电脑上的二维码。

![Android 登录页提供扫码登录、从相册识别和粘贴配对链接三种方式。](../../assets/install/android-zh.png)

## iOS

1. 在 iPhone 上安装 TestFlight，打开 [hi harness 测试邀请](https://testflight.apple.com/join/NKF5XE3n)，在 TestFlight 中安装小嗨。
2. 在电脑上打开 **设置 → 多端连接**，通过 Direct 或 Relay Hub [配对 iPhone](multi-device.md)。任务仍在电脑上执行，请保持电脑联网并避免休眠。

Relay Hub 邀请只用于开通中继服务。选择 Direct 直连时，无需申请 Hub。

## Web

用浏览器打开[小嗨网页版](https://web.hi-harness.com/)，按[浏览器配对步骤](multi-device.md#web)连接电脑。无需安装。

如果你还想把小嗨运行在另一台电脑上，可以[单独部署运行服务](../developers/source-dev.md#build-and-start-the-runtime-service)。

## 核对安装包

打开同一版本的 [SHA256SUMS.txt](https://github.com/hi-harness/hi-harness/releases/latest/download/SHA256SUMS.txt)，找到对应的文件名。旧版本请用该版发行页附带的校验文件。

- **Mac** 打开「终端」，输入 `shasum -a 256` 和一个空格，把文件拖进窗口，按回车。
- **Windows** 打开 PowerShell，输入 `Get-FileHash -Algorithm SHA256` 和一个空格，再输入带引号的文件路径，按回车。
- **Android** 可以先在电脑上用上述方法核对 APK，再传到手机。

核对 SHA-256 值时可以忽略字母大小写。如果结果和文件名旁的值不符，请勿打开安装包。
