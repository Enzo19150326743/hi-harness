import CryptoKit
import ExpoModulesCore
import Foundation
import UIKit
import UserNotifications

private let registration = Notification.Name("HhPushRegistration")

func fingerprint(_ value: String) -> String {
  SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
}

private let opened = Notification.Name("HhPushOpened")

// Only opaque references cross APNs. The authenticated Runtime resolves them on tap.
private struct Notice {
  let binding: String
  let reference: String
  let thread: String?

  init?(_ info: [AnyHashable: Any]) {
    guard let binding = info["hhBinding"] as? String,
          let reference = info["hhNotice"] as? String,
          binding.count == 64, reference.count == 64 else { return nil }
    self.binding = binding
    self.reference = reference
    thread = info["hhThread"] as? String
  }

  func matches(_ chat: (binding: String, conversation: String)?) -> Bool {
    guard let chat, chat.binding == binding, let thread else { return false }
    return thread == fingerprint(reference + "\n" + chat.conversation)
  }
}

// All access is serialized on the main queue, including the cold-start Scene callback.
private var visibleChat: (binding: String, conversation: String)?
private var pendingOpen: Notice?
private var lastOpen: String?

public final class HhPushSubscriber: ExpoAppDelegateSubscriber, UNUserNotificationCenterDelegate {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    return true
  }

  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data) {
    let token = data.map { String(format: "%02x", $0) }.joined()
    NotificationCenter.default.post(name: registration, object: token)
  }

  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    NotificationCenter.default.post(name: registration, object: nil)
  }

  public func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let notice = Notice(notification.request.content.userInfo)
    DispatchQueue.main.async {
      let viewing = UIApplication.shared.applicationState == .active && notice?.matches(visibleChat) == true
      completionHandler(viewing ? [] : [.banner, .list, .sound])
    }
  }

  public static func capture(_ response: UNNotificationResponse) {
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
          let notice = Notice(response.notification.request.content.userInfo),
          notice.reference != lastOpen else { return }
    lastOpen = notice.reference
    pendingOpen = notice
    NotificationCenter.default.post(name: opened, object: nil)
  }

  public func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    DispatchQueue.main.async {
      Self.capture(response)
      completionHandler()
    }
  }
}

public final class HhPushModule: Module {
  private var observer: NSObjectProtocol?
  private var openObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("HhPush")
    Events("registration", "opened")

    OnStartObserving { [weak self] in
      self?.openObserver = NotificationCenter.default.addObserver(
        forName: opened, object: nil, queue: .main
      ) { [weak self] _ in self?.sendEvent("opened", [:]) }
      self?.observer = NotificationCenter.default.addObserver(
        forName: registration, object: nil, queue: .main
      ) { [weak self] result in
        if let token = result.object as? String {
          let defaults = UserDefaults.standard
          let key = "hh.push.installationId"
          let installation = defaults.string(forKey: key) ?? UUID().uuidString
          defaults.set(installation, forKey: key)
          self?.sendEvent("registration", [
            "token": token, "fingerprint": fingerprint(token),
            "installationId": installation, "appId": Bundle.main.bundleIdentifier ?? ""
          ])
        } else {
          self?.sendEvent("registration", ["failed": true])
        }
      }
    }
    OnStopObserving { [weak self] in
      if let observer = self?.openObserver {
        NotificationCenter.default.removeObserver(observer)
        self?.openObserver = nil
      }
      if let observer = self?.observer {
        NotificationCenter.default.removeObserver(observer)
        self?.observer = nil
      }
    }

    AsyncFunction("setVisibleChat") { (deviceId: String, conversation: String?) in
      visibleChat = conversation.map { (fingerprint(deviceId), $0) }
    }.runOnQueue(.main)

    AsyncFunction("pendingOpen") { (deviceId: String) -> String? in
      pendingOpen?.binding == fingerprint(deviceId) ? pendingOpen?.reference : nil
    }.runOnQueue(.main)

    AsyncFunction("finishOpen") { (deviceId: String, reference: String) -> Bool in
      guard pendingOpen?.binding == fingerprint(deviceId), pendingOpen?.reference == reference else { return false }
      pendingOpen = nil
      return true
    }.runOnQueue(.main)

    AsyncFunction("delivered") { (deviceId: String) async -> [String] in
      let binding = fingerprint(deviceId)
      return await UNUserNotificationCenter.current().deliveredNotifications().compactMap { item in
        guard let notice = Notice(item.request.content.userInfo), notice.binding == binding else { return nil }
        return notice.reference
      }
    }

    AsyncFunction("clearRead") { (deviceId: String, references: [String]) async in
      let center = UNUserNotificationCenter.current()
      let binding = fingerprint(deviceId)
      let read = Set(references)
      let ids = await center.deliveredNotifications().compactMap { item -> String? in
        guard let notice = Notice(item.request.content.userInfo), notice.binding == binding,
              read.contains(notice.reference) else { return nil }
        return item.request.identifier
      }
      center.removeDeliveredNotifications(withIdentifiers: ids)
    }

    AsyncFunction("permission") { (prompt: Bool) async throws -> String in
      let center = UNUserNotificationCenter.current()
      var settings = await center.notificationSettings()
      if settings.authorizationStatus == .notDetermined {
        guard prompt else { return "unknown" }
        _ = try await center.requestAuthorization(options: [.alert, .sound])
        settings = await center.notificationSettings()
      }
      // iOS chooses the presentation style, including quiet delivery.
      switch settings.authorizationStatus {
      case .authorized, .provisional, .ephemeral: return "allowed"
      case .notDetermined: return "unknown"
      default: return "denied"
      }
    }

    AsyncFunction("register") {
      UIApplication.shared.registerForRemoteNotifications()
    }.runOnQueue(.main)

    AsyncFunction("clearDelivered") { (deviceId: String) async in
      let center = UNUserNotificationCenter.current()
      let binding = fingerprint(deviceId)
      let ids = await center.deliveredNotifications().compactMap { item in
        item.request.content.userInfo["hhBinding"] as? String == binding ? item.request.identifier : nil
      }
      center.removeDeliveredNotifications(withIdentifiers: ids)
    }
  }
}
