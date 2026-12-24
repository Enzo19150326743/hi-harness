import ExpoModulesCore
import Foundation

public final class HhDictationModule: Module {
  private var active: DictationSession?
  private let preferenceKey = "hh.dictation.allowAppleOnline"

  private var allowOnline: Bool {
    UserDefaults.standard.object(forKey: preferenceKey) as? Bool ?? true
  }

  public func definition() -> ModuleDefinition {
    Name("HhDictation")
    Events("onDictation")

    Function("allowsOnlineRecognition") { self.allowOnline }
    Function("setOnlineRecognition") { (enabled: Bool) in
      UserDefaults.standard.set(enabled, forKey: self.preferenceKey)
    }

    AsyncFunction("prepare") { [weak self] (id: String, locale: String) in
      guard let self else { return }
      self.active?.cancel()
      let session = DictationSession(id: id, onLevel: { [weak self] level in
        guard let self, self.active?.id == id else { return }
        self.sendEvent("onDictation", ["id": id, "kind": "level", "level": level])
      }) { [weak self] kind, text, reason in
        guard let self, self.active?.id == id else { return }
        if kind == "error" || kind == "final" { self.active = nil }
        self.sendEvent("onDictation", ["id": id, "kind": kind, "text": text, "reason": reason])
      }
      self.active = session
      session.prepare(locale, allowOnline: self.allowOnline)
    }.runOnQueue(.main)

    AsyncFunction("start") { [weak self] (id: String) in
      guard let self, self.active?.id == id else { return }
      self.active?.beginCapture(allowOnline: self.allowOnline)
    }.runOnQueue(.main)

    AsyncFunction("enteredCancelTarget") { [weak self] (id: String) in
      guard let self, self.active?.id == id else { return }
      self.active?.enteredCancelTarget()
    }.runOnQueue(.main)

    AsyncFunction("finish") { [weak self] (id: String) in
      guard let self else { return }
      if self.active?.id == id { self.active?.finish() }
    }.runOnQueue(.main)

    AsyncFunction("cancel") { [weak self] (id: String) in
      guard let self else { return }
      if self.active?.id == id {
        self.active?.cancel()
        self.active = nil
      }
    }.runOnQueue(.main)

    OnAppEntersBackground { [weak self] in
      DispatchQueue.main.async { self?.active?.interrupt() }
    }
    OnDestroy { [weak self] in
      let session = self?.active
      DispatchQueue.main.async { session?.cancel() }
    }
  }
}
