import AppKit
import LocalAuthentication

/// A grant belongs to the current signed-in desktop identity and never leaves this process.
@MainActor final class DesktopDeviceAccess: NSObject {
    typealias Evaluate = @MainActor (LAContext, String) async throws -> Bool
    private let evaluate: Evaluate
    private let now: () -> ContinuousClock.Instant
    private let onLock: () -> Void
    private var context: LAContext?
    private var grant: (identity: String, deadline: ContinuousClock.Instant)?
    private var expiry: Task<Void, Never>?

    init(now: @escaping () -> ContinuousClock.Instant = { .now },
         evaluate: @escaping Evaluate = { context, reason in
             try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
         },
         onLock: @escaping () -> Void) {
        self.now = now
        self.evaluate = evaluate
        self.onLock = onLock
        super.init()
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(invalidate(_:)),
            name: NSWorkspace.screensDidSleepNotification, object: nil)
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(invalidate(_:)),
            name: Notification.Name("com.apple.screenIsLocked"), object: nil, suspensionBehavior: .deliverImmediately)
        NotificationCenter.default.addObserver(self, selector: #selector(invalidate(_:)),
            name: NSApplication.willTerminateNotification, object: nil)
    }

    deinit {
        expiry?.cancel()
        context?.invalidate()
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        DistributedNotificationCenter.default().removeObserver(self)
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func invalidate(_ notification: Notification) { lock() }

    func lock() {
        guard context != nil || grant != nil else { return }
        expiry?.cancel()
        expiry = nil
        grant = nil
        context?.invalidate()
        context = nil
        onLock()
    }

    func isUnlocked(for identity: String) -> Bool {
        guard let grant else { return false }
        return grant.identity == identity && now() < grant.deadline
    }

    func authorize(for identity: String, reason: String) async throws -> Bool {
        if isUnlocked(for: identity) { return true }
        guard context == nil else { return false }
        expiry?.cancel()
        grant = nil
        let prompt = LAContext()
        context = prompt
        defer { if context === prompt { context = nil } }
        do {
            guard try await evaluate(prompt, reason), context === prompt else { return false }
        } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
            return false
        }
        let deadline = now() + .seconds(300)
        grant = (identity, deadline)
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(until: deadline, clock: .continuous) }
            catch { return }
            guard !Task.isCancelled else { return }
            self?.lock()
        }
        return true
    }

    /// Enforce sensitive writes even when a caller skips the renderer's dialog.
    static func requiresUnlock(path: String, body: Any?) -> Bool {
        if path == "/v1/devices/pairing" { return true }
        guard path == "/v1/direct-access/settings" else { return false }
        guard let fields = body as? [String: Any], fields.count == 1,
              fields["serviceName"] is String else { return true }
        return false
    }
}
