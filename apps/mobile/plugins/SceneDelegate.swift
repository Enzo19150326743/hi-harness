import HhPush
import React
import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let app = UIApplication.shared.delegate as? AppDelegate,
          let factory = app.reactNativeFactory else { return }

    if let response = connectionOptions.notificationResponse {
      HhPushSubscriber.capture(response)
    }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    app.window = window

    // React Native reads the cold-start URL from launch options before JS subscribes.
    var launchOptions = app.initialLaunchOptions ?? [:]
    app.initialLaunchOptions = nil
    if let context = connectionOptions.urlContexts.first {
      launchOptions[.url] = context.url
    } else if let url = connectionOptions.userActivities.first?.webpageURL {
      launchOptions[.url] = url
    }

    factory.startReactNative(withModuleName: "main", in: window, launchOptions: launchOptions)
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    for context in contexts {
      var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
      options[.sourceApplication] = context.options.sourceApplication
      options[.annotation] = context.options.annotation
      RCTLinkingManager.application(UIApplication.shared, open: context.url, options: options)
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    RCTLinkingManager.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }
}
