import AppKit
import SwiftUI
import UserNotifications
import CryptoKit

private final class CompanionPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}
private final class CompanionSpeechPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor final class DesktopCompanion: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    // Keep the blue brand color in both light and dark menu bars.
    static let statusIcon: NSImage = {
        guard let url = Bundle.main.url(forResource: "HHStatusIcon", withExtension: "png"),
              let image = NSImage(contentsOf: url) else { fatalError("Missing Blue Homie status icon") }
        image.size = NSSize(width: 22, height: 22)
        image.isTemplate = false
        return image
    }()
    @Published private(set) var petScale: Double = {
        let saved = UserDefaults.standard.double(forKey: "companion.petScale")
        return saved.isFinite && (0.25...5).contains(saved) ? saved : 1
    }()
    @Published private(set) var petVisible = false {
        didSet {
            guard oldValue != petVisible else { return }
            statusItem?.menu?.items.first { $0.action == #selector(togglePetVisibility) }?.title = petVisibilityMenuTitle
            onPetVisibilityChanged?(petVisible)
        }
    }
    var onPetVisibilityChanged: ((Bool) -> Void)?
    var onPetFrameChanged: (() -> Void)?
    private var petCompacted = false
    var visiblePetFrame: NSRect? { petVisible ? pet?.frame : nil }
    var petVisibilityMenuTitle: String {
        petVisible ? DesktopLanguage.text("隐藏宠物", "Hide pet") : DesktopLanguage.text("展示宠物", "Show pet")
    }
    @Published private(set) var petLabelAutoHide = UserDefaults.standard.bool(forKey: "companion.petLabelAutoHide")
    func setPetLabelAutoHide(_ enabled: Bool) {
        petLabelAutoHide = enabled
        defaults.set(enabled, forKey: "companion.petLabelAutoHide")
    }
    var petWindowSize: NSSize { NSSize(width: 128 * petScale, height: 140 * petScale) }
    func setPetScale(_ scale: Double) throws {
        guard scale.isFinite, (0.25...5).contains(scale) else { throw BridgeError(code: "invalid_request") }
        petScale = scale
        defaults.set(scale, forKey: "companion.petScale")
        if let pet {
            let size = petWindowSize
            pet.setFrame(NSRect(origin: clamped(pet.frame.origin, size: size), size: size), display: true)
            didMove()
        }
    }
    @Published var items: [CompanionItem] = [] { didSet { updateStatusItem(); onUnreadChanged?(); loadApprovalContexts() } }
    @Published private(set) var confirmationContexts: [String: String] = [:]
    @Published private(set) var confirming: String?
    @Published private(set) var confirmationFailures = Set<String>()
    @Published private(set) var submittedApprovals = Set<String>()
    private var approvalLookup: Task<Void, Never>?
    private var approvalDecision: Task<Void, Never>?
    private var approvalItems: [CompanionItem]?
    private var approvalIdentity: String?
    @Published var runningCount = 0
    @Published var queuedCount = 0
    @Published var activeWork: [CompanionWork] = []
    @Published var connection = "connecting" {
        didSet { if connection == "signed-out" { usage.dismiss() } }
    }
    @Published var agentName = DesktopLanguage.defaultAgentName
    @Published var notificationsEnabled = false
    @Published var notificationError = ""
    @Published var noticeExpired = false
    @Published var resultNotificationsEnabled = true
    @Published var showNotificationPreviews = false
    @Published var mutedUntil: Date?
    @Published private(set) var speech: CompanionSpeech?
    @Published private(set) var speechBelowPet = false
    let pets: DesktopPets
    var onManagePets: (() -> Void)?
    @objc func managePets() { onManagePets?() }
    let preview: Bool
    var onOpen: ((CompanionItem?) -> Void)?
    var onOpenBudget: (() -> Void)?
    var onUnreadChanged: (() -> Void)?
    var isViewing: ((CompanionItem) -> Bool)?
    var isForeground: (() -> Bool)?
    private let accounts: DesktopAccounts?
    lazy var usage = CompanionUsage(accounts: accounts)
    private let config: CollectorConfig?
    private let transport = LocalTransport()
    private lazy var sync = DesktopSync(session: transport.session)
    private var ledger = CompanionLedger()
    private var allItems: [CompanionItem] = []
    private var isClosed = false
    private var generation = UUID()
    private var scopeKey = ""
    private var refreshTask: Task<Void, Never>?
    private var budgetTask: Task<Void, Never>?
    private var resultTask: Task<Void, Never>?
    private var pendingResults: Set<String> = []
    private var reconnectTask: Task<Void, Never>?
    private var socketOpen = false
    private var cursor: String?
    private var retry = 0
    private var panel: NSPanel?
    private var panelClickMonitors: [Any] = []
    private var pet: NSPanel?
    private var speechPanel: NSPanel?
    private var speechTask: Task<Void, Never>?
    private var statusItem: NSStatusItem?
    private var observers: [NSObjectProtocol] = []
    private var previewScene = "idle"
    private var defaults: UserDefaults { .standard }
    var unreadCount: Int { items.filter { !ledger.seen.contains($0.key) }.count }
    var unread: CompanionUnread { ledger.unread(items) }
    var pendingCount: Int { items.filter(\.requiresAction).count }
    var resultCount: Int { items.filter { !$0.requiresAction }.count }
    var spriteState: CompanionSpriteState {
        if items.contains(where: { ["failed", "unknown"].contains($0.kind) }) { return .failed }
        if pendingCount > 0 { return .waiting }
        if runningCount > 0 { return .working }
        if resultCount > 0 { return .review }
        return .idle
    }
    var spriteEventKey: String? {
        switch spriteState {
        case .working: return activeWork.last?.id
        case .failed: return items.last { ["failed", "unknown"].contains($0.kind) }?.key
        case .waiting: return items.last { $0.requiresAction }?.key
        case .review: return items.last?.key
        default: return nil
        }
    }
    var isMuted: Bool { mutedUntil.map { $0 > Date() } ?? false }
    init(accounts: DesktopAccounts? = nil, config: CollectorConfig? = nil, preview: Bool = false, pets: DesktopPets? = nil) {
        self.accounts = accounts; self.config = config; self.preview = preview
        self.pets = pets ?? DesktopPets()
        super.init()
    }
    func show() {
        guard !isClosed else { return }
        if pet != nil { revealPet(); return }
        let pet = CompanionPanel(contentRect: NSRect(origin: .zero, size: petWindowSize), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        pet.title = DesktopLanguage.text("hi harness 桌宠", "hi harness pet")
        pet.isOpaque = false; pet.backgroundColor = .clear; pet.hasShadow = false
        pet.level = .floating; pet.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        pet.acceptsMouseMovedEvents = true
        pet.isMovableByWindowBackground = true; pet.hidesOnDeactivate = false
        pet.contentView = NSHostingView(rootView: CompanionPetView(model: self).focusEffectDisabled())
        let screen = (NSScreen.main ?? NSScreen.screens[0]).visibleFrame
        let saved = defaults.string(forKey: "companion.position").map { NSPointFromString($0) }
        let origin = saved ?? NSPoint(x: screen.maxX - 160, y: screen.minY + 36)
        pet.setFrameOrigin(clamped(origin, size: pet.frame.size))
        pet.contentView?.layoutSubtreeIfNeeded()
        pet.contentView?.displayIfNeeded()
        pet.alphaValue = 0
        pet.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.5
            context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            pet.animator().alphaValue = 1
        }
        self.pet = pet
        petVisible = true
        let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let menu = NSMenu()
        menu.addItem(withTitle: DesktopLanguage.text("打开 hi harness", "Open hi harness"), action: #selector(openHH), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: DesktopLanguage.openPetMessages, action: #selector(togglePanel), keyEquivalent: "")
        menu.addItem(withTitle: DesktopLanguage.text("管理宠物…", "Manage pets…"), action: #selector(managePets), keyEquivalent: "")
        menu.addItem(withTitle: petVisibilityMenuTitle, action: #selector(togglePetVisibility), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: DesktopLanguage.text("退出 hi harness", "Quit hi harness"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        for item in menu.items where item.action != #selector(NSApplication.terminate(_:)) { item.target = self }
        status.menu = menu; statusItem = status; updateStatusItem()
        observers.append(NotificationCenter.default.addObserver(forName: NSWindow.didMoveNotification, object: pet, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.didMove() }
        })
        observers.append(NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.viewingDidChange() }
        })
        observers.append(NotificationCenter.default.addObserver(forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.viewingDidChange() }
        })
        observers.append(NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.didMove() }
        })
        if preview { setPreview("attention"); NSApplication.shared.setActivationPolicy(.regular); NSApplication.shared.activate(ignoringOtherApps: true) }
        else { UNUserNotificationCenter.current().delegate = self; resetIdentity() }
    }
    private func updateStatusItem() {
        guard let button = statusItem?.button else { return }
        let count = unreadCount
        let label = count > 0 ? DesktopLanguage.text("hi harness，\(count) 条未读消息", "hi harness, \(count) unread messages") : DesktopLanguage.text("hi harness，没有未读消息", "hi harness, no unread messages")
        button.toolTip = label
        button.setAccessibilityLabel(label)
        button.image = Self.statusIcon
        button.imagePosition = .imageLeading
        button.font = .monospacedDigitSystemFont(ofSize: 10, weight: .medium)
        button.title = count > 0 ? (count > 99 ? "99+" : String(count)) : ""
    }

    @objc func openHH() { open() }
    func close() {
        isClosed = true
        resetApprovals()
        dismissSpeech(); speechPanel?.close(); speechPanel = nil
        budgetTask?.cancel(); budgetTask = nil
        generation = UUID(); refreshTask?.cancel(); reconnectTask?.cancel(); resultTask?.cancel(); pendingResults = []; sync.close()
        refreshTask = nil; reconnectTask = nil; resultTask = nil
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        dismissPanel(); pet?.close(); panel?.close(); pet = nil; panel = nil; petVisible = false
        if let statusItem { NSStatusBar.system.removeStatusItem(statusItem) }; statusItem = nil
        allItems = []; items = []; runningCount = 0; queuedCount = 0; activeWork = []; noticeExpired = false
        notificationsEnabled = false
        let center = UNUserNotificationCenter.current()
        if (center.delegate as AnyObject?) === self {
            center.delegate = nil
            center.removeAllPendingNotificationRequests()
            center.removeAllDeliveredNotifications()
        }
    }
    func hideForIdentityChange() {
        dismissSpeech()
        dismissPanel()
        petVisible = false
        if let pet {
            NSAnimationContext.runAnimationGroup({ context in
                context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.5
                context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                pet.animator().alphaValue = 0
            }, completionHandler: { [weak self, weak pet] in
                Task { @MainActor in
                    guard let self, !self.petVisible else { return }
                    pet?.orderOut(nil)
                }
            })
        }
    }
    func resetIdentity() {
        resetApprovals()
        guard !isClosed else { return }
        dismissSpeech()
        budgetTask?.cancel(); budgetTask = nil
        generation = UUID(); refreshTask?.cancel(); reconnectTask?.cancel(); resultTask?.cancel(); pendingResults = []; sync.close()
        refreshTask = nil; reconnectTask = nil; resultTask = nil; socketOpen = false; cursor = nil; retry = 0
        allItems = []; items = []; runningCount = 0; queuedCount = 0; activeWork = []; noticeExpired = false
        ledger = CompanionLedger(); scopeKey = ""; agentName = DesktopLanguage.defaultAgentName; mutedUntil = nil
        notificationsEnabled = false; resultNotificationsEnabled = true; showNotificationPreviews = false; notificationError = ""; dismissPanel()
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        refresh()
        let current = generation
        budgetTask = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { return }
                guard let self, self.generation == current else { return }
                await self.presentBudgetPause(generation: current)
            }
        }
    }
    private func refresh() {
        guard refreshTask == nil, let accounts, let config else { return }
        let current = generation
        refreshTask = Task { [weak self] in
            guard let self else { return }
            defer { if self.generation == current { self.refreshTask = nil } }
            do {
                guard let credential = try accounts.identity.current() else { self.connection = "signed-out"; return }
                if self.scopeKey.isEmpty {
                    guard let session = try await accounts.request("/v1/auth/session") as? [String: Any],
                          let account = session["account"] as? [String: Any], let accountId = account["accountId"] as? String, let tenantId = account["tenantId"] as? String,
                          let agent = session["agent"] as? [String: Any], let name = agent["name"] as? String else { self.connection = "signed-out"; return }
                    guard self.generation == current else { return }
                    self.agentName = agent["usesDefaultName"] as? Bool == true ? DesktopLanguage.defaultAgentName : name
                    let scope = config.url + "\n" + tenantId + "\n" + accountId + "\n" + credential.agentId
                    self.scopeKey = "companion." + SHA256.hash(data: Data(scope.utf8)).map { String(format: "%02x", $0) }.joined()
                    self.ledger = CompanionLedger(seen: self.defaults.stringArray(forKey: self.scopeKey + ".seen") ?? [], attempted: self.defaults.stringArray(forKey: self.scopeKey + ".attempted") ?? [], delivered: self.defaults.stringArray(forKey: self.scopeKey + ".delivered") ?? [], dismissed: self.defaults.stringArray(forKey: self.scopeKey + ".dismissed") ?? [])
                    self.notificationsEnabled = self.defaults.bool(forKey: self.scopeKey + ".enabled")
                    self.resultNotificationsEnabled = self.defaults.object(forKey: self.scopeKey + ".results") as? Bool ?? true
                    self.showNotificationPreviews = self.defaults.bool(forKey: self.scopeKey + ".previews")
                    self.mutedUntil = self.defaults.object(forKey: self.scopeKey + ".muted") as? Date
                }
                let raw = try await accounts.request("/v1/notifications")
                let snapshot = try JSONDecoder().decode(CompanionSnapshot.self, from: JSONSerialization.data(withJSONObject: raw))
                guard self.generation == current, !Task.isCancelled else { return }
                if self.connection != "connected" { self.clearApprovalContexts() }
                self.connection = "connected"; self.retry = 0
                self.runningCount = snapshot.runningCount; self.queuedCount = snapshot.queuedCount
                self.activeWork = snapshot.activeWork ?? []
                let keys = Set(snapshot.items.map(\.key))
                self.confirmationFailures.formIntersection(keys)
                self.submittedApprovals.formIntersection(keys)
                self.allItems = snapshot.items
                let fresh = self.ledger.receive(snapshot.items)
                for item in snapshot.items where self.isViewing?(item) == true {
                    self.ledger.markSeen(item.key)
                }
                self.items = self.ledger.visible(snapshot.items); self.saveLedger()
                self.cursor = snapshot.cursor
                self.clearResolvedNotifications()
                await self.present(fresh.filter(\.requiresAction), generation: current)
                guard self.generation == current, !Task.isCancelled else { return }
                self.queueResults(fresh.filter { !$0.requiresAction })
                if !self.socketOpen { self.connect() }
                await self.presentBudgetPause(generation: current)
            } catch {
                guard self.generation == current, !Task.isCancelled else { return }
                self.connection = "offline"
                if let error = error as? BridgeError, ["unauthenticated", "identity_changed"].contains(error.code) {
                    self.dismissSpeech()
                    self.items = []; self.allItems = []; self.connection = "signed-out"; self.sync.close()
                    return
                }
                self.scheduleReconnect()
            }
        }
    }
    private func connect() {
        guard let accounts, let config, let credential = try? accounts.identity.current() else { return }
        let current = generation
        socketOpen = true
        var url = URLComponents(url: CollectorApp.request(config, "/v1/sync").url!, resolvingAgainstBaseURL: false)!
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        sync.open(id: current.uuidString, url: url.url!, token: credential.token, agentId: credential.agentId, cursor: cursor) { [weak self] event in
            guard let self, self.generation == current else { return }
            if event["type"] as? String == "close" { self.connection = "offline"; self.scheduleReconnect(); return }
            guard let message = event["event"] as? [String: Any] else { return }
            if ["invalidate", "snapshot"].contains(message["type"] as? String ?? "") {
                self.scheduleRefresh()
            } else if message["type"] as? String == "error" {
                if message["code"] as? String == "unauthenticated" { self.dismissSpeech(); self.items = []; self.connection = "signed-out"; self.sync.close() }
                else { self.cursor = nil; self.scheduleReconnect() }
            }
        }
    }
    private func scheduleRefresh() {
        // Coalesce tool-stream invalidations instead of downloading history for every token.
        guard reconnectTask == nil else { return }
        let current = generation
        reconnectTask = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: 700_000_000) } catch { return }
            guard let self, self.generation == current else { return }
            self.reconnectTask = nil
            if let pending = self.refreshTask { await pending.value }
            guard self.generation == current else { return }
            self.refresh()
        }
    }
    private func scheduleReconnect() {
        sync.close(); socketOpen = false
        guard reconnectTask == nil else { return }
        let current = generation
        let delay = min(30, pow(2, Double(retry))); retry += 1
        reconnectTask = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) } catch { return }
            guard let self, self.generation == current else { return }
            self.reconnectTask = nil; self.refresh()
        }
    }
    private func saveLedger() {
        guard !scopeKey.isEmpty else { return }
        defaults.set(Array(ledger.attempted).sorted(), forKey: scopeKey + ".attempted")
        defaults.set(Array(ledger.seen).sorted(), forKey: scopeKey + ".seen")
        defaults.set(Array(ledger.delivered).sorted(), forKey: scopeKey + ".delivered")
        defaults.set(Array(ledger.dismissed).sorted(), forKey: scopeKey + ".dismissed")
    }
    private func clearResolvedNotifications() {
        if let speech {
            self.speech = speech.retaining(allItems, seen: ledger.seen)
            if self.speech == nil { dismissSpeech() }
            else { positionSpeech() }
        }
        let current = generation, scope = scopeKey
        UNUserNotificationCenter.current().getDeliveredNotifications { [weak self] notifications in
            Task { @MainActor in
                guard let self, self.generation == current else { return }
                let unseen = Set(self.allItems.filter { !self.ledger.seen.contains($0.key) }.map(\.key))
                let expired = notifications.filter {
                    guard $0.request.content.userInfo["scope"] as? String == scope,
                          let keys = $0.request.content.userInfo["keys"] as? [String] else { return false }
                    return keys.contains { !unseen.contains($0) }
                }.map { $0.request.identifier }
                let ownCount = notifications.filter { $0.request.content.userInfo["scope"] as? String == scope }.count
                if ownCount > 0 { NSLog("hi harness notification store: current=%ld removed=%ld", ownCount, expired.count) }
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: expired)
            }
        }
    }
    func open(_ item: CompanionItem? = nil) {
        guard !isClosed else { return }
        dismissSpeech()
        dismissPanel()
        if preview { togglePanel(); return }
        onOpen?(item)
    }
    func openNotice(_ key: String) { openNotices([key]) }
    private func openNotices(_ keys: [String]) {
        let matching = allItems.filter { keys.contains($0.key) }
        let destinations = keys.count == 1 ? matching : ledger.visible(matching)
        if destinations.count == 1, let item = destinations.first {
            open(item)
        } else {
            if panel?.isVisible != true { togglePanel() }
            noticeExpired = destinations.isEmpty
        }
    }
    func viewingDidChange() {
        if isForeground?() == true {
            dismissSpeech()
            resultTask?.cancel(); resultTask = nil; pendingResults = []
        }
        for item in allItems where isViewing?(item) == true { ledger.markSeen(item.key) }
        items = ledger.visible(allItems); saveLedger()
        if !preview { clearResolvedNotifications() }
    }
    func markResultsRead() {
        for item in items where !item.requiresAction { ledger.markSeen(item.key) }
        items = ledger.visible(allItems); saveLedger(); if !preview { clearResolvedNotifications() }
    }
    func dismissReminder(_ item: CompanionItem) {
        ledger.dismiss(item.key)
        items = ledger.visible(allItems); saveLedger()
        if !preview { clearResolvedNotifications() }
    }
    func setResultNotifications(_ enabled: Bool) {
        resultNotificationsEnabled = enabled
        if !scopeKey.isEmpty { defaults.set(enabled, forKey: scopeKey + ".results") }
    }
    func setNotificationPreviews(_ enabled: Bool) {
        showNotificationPreviews = enabled
        if !scopeKey.isEmpty { defaults.set(enabled, forKey: scopeKey + ".previews") }
    }
    private func queueResults(_ candidates: [CompanionItem]) {
        guard !candidates.isEmpty, !isMuted, isForeground?() != true else { return }
        pendingResults.formUnion(candidates.map(\.key))
        guard resultTask == nil else { return }
        let current = generation
        resultTask = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: 5_000_000_000) } catch { return }
            guard let self, self.generation == current else { return }
            let keys = self.pendingResults
            self.pendingResults = []; self.resultTask = nil
            await self.present(self.allItems.filter { keys.contains($0.key) }, generation: current)
        }
    }
    private func noticeText(_ candidates: [CompanionItem]) -> (String, String) {
        let item = candidates[0]
        if candidates.count > 1 {
            return (item.requiresAction ? DesktopLanguage.text("有 \(candidates.count) 件事需要你处理", "\(candidates.count) items need your attention") : DesktopLanguage.text("有 \(candidates.count) 项回复已准备好", "\(candidates.count) replies are ready"), DesktopLanguage.text("打开 hi harness 查看全部事项。", "Open hi harness to view all tasks."))
        }
        if showNotificationPreviews { return (item.displayTitle, String(item.displaySummary.prefix(160))) }
        let titles = ["approval": DesktopLanguage.text("有一项请求等待你确认", "A request needs your confirmation"), "unknown": DesktopLanguage.text("有一项执行结果需要核对", "A run result needs review"), "failed": DesktopLanguage.text("有一项请求未能完成", "A request did not complete"), "result": DesktopLanguage.text("你等待的回复已准备好", "The reply you’re waiting for is ready")]
        return (titles[item.kind]!, DesktopLanguage.text("打开 hi harness 查看详情。", "Open hi harness for details."))
    }
    // Claim is durable before presenting. A lost acknowledgement remains unknown, never retried as a new send.
    private func claimOutputs(_ items: [CompanionItem], channel: String, generation current: UUID) async -> [(CompanionItem, String?)] {
        var claimed: [(CompanionItem, String?)] = []
        for item in items {
            guard generation == current else { break }
            guard let id = item.outputRequestId else { claimed.append((item, nil)); continue }
            guard item.outputChannels?.contains(channel) == true, let accounts else { continue }
            do {
                let reply = try await accounts.request("/v1/outputs/\(id)/claim", post: true, body: ["channelId": channel]) as? [String: Any]
                if let deliveryId = reply?["deliveryId"] as? String {
                    var currentItem = item
                    if let preview = reply?["preview"] as? String { currentItem.summary = preview }
                    claimed.append((currentItem, deliveryId))
                }
            } catch { /* No claim receipt: do not present or try another channel. */ }
        }
        return claimed
    }
    private func reportOutputs(_ claimed: [(CompanionItem, String?)], state: String, generation current: UUID) async {
        for (item, deliveryId) in claimed {
            guard generation == current, let accounts else { return }
            guard let id = item.outputRequestId, let deliveryId else { continue }
            do { _ = try await accounts.request("/v1/outputs/\(id)/receipt", post: true, body: ["deliveryId": deliveryId, "state": state]) }
            catch { /* Host retains unknown; an HTTP failure must not resend the notification. */ }
        }
    }
    // The server claims one attempt per account cycle across Agents and app restarts.
    // Permission/quiet mode are checked before claiming; an uncertain send is never retried.
    private func presentBudgetPause(generation current: UUID) async {
        guard generation == current, !scopeKey.isEmpty, !isMuted, notificationsEnabled, let accounts else { return }
        do {
            guard let budget = try await accounts.request("/v1/background-budget") as? [String: Any],
                  budget["allowed"] as? Bool == false, budget["pausedThisCycle"] as? Bool == true,
                  let cycle = budget["cycleStart"] as? String else { return }
            let center = UNUserNotificationCenter.current()
            let settings = await center.notificationSettings()
            guard generation == current, !isMuted, notificationsEnabled, settings.authorizationStatus == .authorized else { return }
            let claim = try await accounts.request("/v1/background-budget/notification", post: true, body: ["cycleStart": cycle]) as? [String: Any]
            guard claim?["claimed"] as? Bool == true, generation == current, !isMuted, notificationsEnabled else { return }
            let content = UNMutableNotificationContent()
            content.title = DesktopLanguage.text("后台预算已用尽", "Background budget exhausted")
            content.body = DesktopLanguage.text("自动任务已暂停，用户消息不受影响。点击查看或调整后台预算。", "Automatic tasks are paused. Your requests are unaffected. Click to view or adjust the background budget.")
            content.threadIdentifier = scopeKey
            content.userInfo = ["scope": scopeKey, "budgetCycle": cycle]
            let identifier = scopeKey + ":budget:" + cycle
            try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
            if generation != current { center.removeDeliveredNotifications(withIdentifiers: [identifier]) }
        } catch {
            if generation == current {
                notificationError = DesktopLanguage.text("预算通知暂不可用，请在模型消耗页查看后台预算。", "Budget notification unavailable. Check the background budget on the Model usage page.")
            }
        }
    }
    private func present(_ candidates: [CompanionItem], generation current: UUID) async {
        guard generation == current, !isMuted, isForeground?() != true else { return }
        let live = Set(allItems.map(\.key))
        var candidates = candidates.filter {
            live.contains($0.key) && !ledger.seen.contains($0.key)
                && isViewing?($0) != true && ($0.requiresAction || resultNotificationsEnabled)
        }
        if pet?.isVisible == true, panel?.isVisible != true, CompanionSpeech(candidates) != nil {
            let claimed = await claimOutputs(candidates.filter { $0.outputChannels == nil || $0.outputChannels!.contains("companion_bubble") }, channel: "companion_bubble", generation: current)
            guard generation == current else { return }
            let live = claimed.filter { !ledger.seen.contains($0.0.key) && isViewing?($0.0) != true }
            let shown = showSpeech(live.map { $0.0 })
            if shown { ledger.markDelivered(live.map { $0.0 }); saveLedger() }
            await reportOutputs(live, state: shown ? "accepted" : "failed", generation: current)
            await reportOutputs(claimed.filter { entry in !live.contains(where: { $0.0.key == entry.0.key }) }, state: "failed", generation: current)
            return
        }
        candidates.removeAll { !$0.systemNotification }
        guard !candidates.isEmpty else { return }
        guard notificationsEnabled else { return }
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard generation == current, !isMuted, notificationsEnabled, isForeground?() != true else { return }
        guard settings.authorizationStatus == .authorized else {
            notificationError = DesktopLanguage.text("系统通知未允许，请到系统设置 → 通知中检查当前 hi harness 应用。", "System notifications aren’t allowed. Check hi harness in System Settings → Notifications.")
            return
        }
        // Permission queries yield. Recheck reading/focus so a late answer cannot cause
        // a banner after the user has already opened or resolved the item.
        let keys = Set(candidates.map(\.key))
        var remaining = allItems.filter { keys.contains($0.key) && $0.systemNotification && !ledger.seen.contains($0.key) && isViewing?($0) != true && ($0.requiresAction || resultNotificationsEnabled) }
        guard !remaining.isEmpty else { return }
        guard isForeground?() != true else { return }
        let claimed = await claimOutputs(remaining, channel: "desktop_notification", generation: current)
        guard generation == current else { return }
        guard !isMuted, notificationsEnabled, isForeground?() != true else {
            await reportOutputs(claimed, state: "failed", generation: current); return
        }
        remaining = claimed.map { $0.0 }.filter { !ledger.seen.contains($0.key) && isViewing?($0) != true }
        await reportOutputs(claimed.filter { entry in !remaining.contains(where: { $0.key == entry.0.key }) }, state: "failed", generation: current)
        guard !remaining.isEmpty else { return }
        let sent = claimed.filter { entry in remaining.contains(where: { $0.key == entry.0.key }) }
        let (liveTitle, liveBody) = noticeText(remaining)
        let content = UNMutableNotificationContent()
        content.title = liveTitle; content.body = liveBody
        content.threadIdentifier = scopeKey
        content.userInfo = ["scope": scopeKey, "keys": remaining.map(\.key)]
        let keyHash = SHA256.hash(data: Data(remaining.map(\.key).sorted().joined(separator: "\n").utf8)).map { String(format: "%02x", $0) }.joined()
        let identifier = scopeKey + ":" + keyHash
        do {
            try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
            guard generation == current else { center.removeDeliveredNotifications(withIdentifiers: [identifier]); return }
            ledger.markDelivered(remaining); saveLedger()
            clearResolvedNotifications()
            await reportOutputs(sent, state: "accepted", generation: current)
        } catch {
            await reportOutputs(sent, state: "unknown_outcome", generation: current)
            if generation == current { notificationError = DesktopLanguage.text("无法确认系统通知已送达，事项仍保留在伙伴面板。", "Delivery is unconfirmed. The task remains in Pet messages.") } }
    }
    func mute() {
        mutedUntil = isMuted ? nil : Date().addingTimeInterval(3600)
        if isMuted {
            dismissSpeech()
            resultTask?.cancel(); resultTask = nil; pendingResults = []
        }
        if !scopeKey.isEmpty { defaults.set(mutedUntil, forKey: scopeKey + ".muted") }
    }
    func setNotifications(_ enabled: Bool) {
        notificationError = ""
        guard !preview else { notificationsEnabled = enabled; return }
        let current = generation
        Task {
            do {
                if enabled {
                    let center = UNUserNotificationCenter.current()
                    let settings = await center.notificationSettings()
                    guard self.generation == current else { return }
                    if settings.authorizationStatus == .denied {
                        self.notificationError = DesktopLanguage.text("系统通知已关闭，请到系统设置 → 通知中允许当前 hi harness 应用。", "System notifications are off. Allow notifications for hi harness in System Settings.")
                        return
                    }
                    let allowed = try await center.requestAuthorization(options: [.alert])
                    guard self.generation == current else { return }
                    guard allowed else { self.notificationError = DesktopLanguage.text("系统通知尚未允许，请在系统设置中开启。", "Allow notifications in System Settings."); return }
                }
                guard self.generation == current else { return }
                self.notificationsEnabled = enabled
                if !self.scopeKey.isEmpty { self.defaults.set(enabled, forKey: self.scopeKey + ".enabled") }
            } catch {
                let error = error as NSError
                NSLog("hi harness notification authorization failed: %@ (%ld)", error.domain, error.code)
                if self.generation == current {
                    self.notificationError = error.domain == UNErrorDomain && error.code == UNError.Code.notificationsNotAllowed.rawValue
                        ? DesktopLanguage.text("系统未允许通知，请到系统设置 → 通知中允许当前 hi harness 应用。", "Allow hi harness notifications in System Settings → Notifications.")
                        : DesktopLanguage.text("暂时无法开启系统通知，请稍后重试。", "Could not enable system notifications. Try again later.")
                }
            }
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        Task { @MainActor [weak self] in
            if let self, !self.isClosed, !self.isMuted, self.notificationsEnabled,
               notification.request.content.userInfo["scope"] as? String == self.scopeKey,
               notification.request.content.userInfo["budgetCycle"] as? String != nil {
                completionHandler([.banner, .list]); return
            }
            guard let self, !self.isMuted, self.notificationsEnabled, self.isForeground?() != true,
                  notification.request.content.userInfo["scope"] as? String == self.scopeKey,
                  let keys = notification.request.content.userInfo["keys"] as? [String],
                  !keys.isEmpty, keys.allSatisfy({ key in
                      !self.ledger.seen.contains(key) && self.allItems.contains { $0.key == key }
                  }) else { completionHandler([]); return }
            completionHandler([.banner, .list])
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        Task { @MainActor [weak self] in
            if let self, !self.isClosed, response.actionIdentifier == UNNotificationDefaultActionIdentifier,
               response.notification.request.content.userInfo["scope"] as? String == self.scopeKey,
               response.notification.request.content.userInfo["budgetCycle"] as? String != nil {
                self.onOpenBudget?()
                completionHandler(); return
            }
            if let self, !self.isClosed, response.actionIdentifier == UNNotificationDefaultActionIdentifier,
               response.notification.request.content.userInfo["scope"] as? String == self.scopeKey,
               let keys = response.notification.request.content.userInfo["keys"] as? [String] {
                self.openNotices(keys)
            }
            // Dismissing a system notification never marks its business item as read/resolved.
            completionHandler()
        }
    }
    private func resetApprovals() {
        approvalDecision?.cancel(); approvalDecision = nil
        confirming = nil; confirmationFailures = []; submittedApprovals = []
        clearApprovalContexts()
    }

    private func clearApprovalContexts() {
        approvalLookup?.cancel(); approvalLookup = nil
        approvalItems = nil; approvalIdentity = nil; confirmationContexts = [:]
    }

    // Only the open panel needs details. Keep them out of the ledger and notification previews.
    private func loadApprovalContexts() {
        guard panel?.isVisible == true, !preview, let accounts else { return }
        guard connection == "connected" else { clearApprovalContexts(); return }
        let pending = items.filter { $0.approvalPath != nil }
        if let approvalItems, approvalIdentity == accounts.identity.revision,
           pending.elementsEqual(approvalItems, by: { $0.matchesApproval($1) }) { return }
        clearApprovalContexts()
        guard !pending.isEmpty else { return }
        approvalItems = pending
        let identity = accounts.identity.revision
        approvalIdentity = identity
        approvalLookup = Task { [weak self] in
            var loaded = Set<String>()
            var retryOnRefresh = false
            for item in pending {
                guard !Task.isCancelled, identity == accounts.identity.revision,
                      let path = item.approvalPath, let runId = item.runId else { return }
                let url = path + "?runId=" + runId
                guard loaded.insert(url).inserted else { continue }
                let result: [String: Any]?
                do {
                    result = try await accounts.request(url, timeout: 8) as? [String: Any]
                } catch let error as BridgeError where ["not_found", "not_implemented", "gateway_http_404"].contains(error.code) {
                    continue // Older gateways retain the review-only action.
                } catch {
                    retryOnRefresh = true
                    continue
                }
                guard !Task.isCancelled, identity == accounts.identity.revision else { return }
                guard result?["runId"] as? String == runId,
                      let requests = result?["requests"] as? [[String: Any]] else { continue }
                for row in pending where row.runId == runId && row.conversationId == item.conversationId {
                    if let request = requests.first(where: { $0["id"] as? String == row.approvalId }),
                       let context = row.confirmationContext(request) {
                        self?.confirmationContexts[row.key] = context
                    }
                }
            }
            // A transient GET failure must not cache a missing context across snapshots.
            if retryOnRefresh, !Task.isCancelled, identity == accounts.identity.revision {
                self?.approvalItems = nil
            }
        }
    }

    func confirmOnce(_ item: CompanionItem) {
        guard !isClosed, connection == "connected", let accounts, confirming == nil,
              let path = item.approvalPath, let runId = item.runId, let approvalId = item.approvalId,
              let identity = approvalIdentity, accounts.identity.revision == identity,
              !submittedApprovals.contains(item.key), !confirmationFailures.contains(item.key),
              items.contains(where: { $0.matchesApproval(item) }), confirmationContexts[item.key] != nil else { return }
        confirming = item.key
        let current = generation
        approvalDecision = Task { [weak self] in
            guard let self, !Task.isCancelled, self.generation == current else { return }
            defer {
                if self.generation == current { self.confirming = nil; self.approvalDecision = nil }
            }
            guard accounts.identity.revision == identity, self.items.contains(where: { $0.matchesApproval(item) }) else { return }
            let body = ["runId": runId, "approvalId": approvalId, "decision": "allow"]
            let result = try? await accounts.request(path, post: true, body: body, timeout: 8) as? [String: Any]
            guard !Task.isCancelled, self.generation == current, accounts.identity.revision == identity else { return }
            if self.items.contains(where: { $0.matchesApproval(item) }) {
                if result?["status"] as? String == "accepted" { self.submittedApprovals.insert(item.key) }
                else { self.confirmationFailures.insert(item.key) }
            }
            // Let the server resolve the item without holding the submit lock through a refresh.
            if self.refreshTask == nil { self.refresh() } else { self.scheduleRefresh() }
        }
    }

    @objc func togglePanel() {
        guard !isClosed else { return }
        dismissSpeech()
        noticeExpired = false
        if panel?.isVisible == true { dismissPanel(); return }
        if panel == nil {
            let panel = CompanionPanel(contentRect: NSRect(x: 0, y: 0, width: 352, height: 380), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.title = DesktopLanguage.text("hi harness 桌宠消息", "hi harness pet messages")
            panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = true
            panel.level = .floating; panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.hidesOnDeactivate = false; panel.isMovableByWindowBackground = true
            panel.acceptsMouseMovedEvents = true
            panel.contentView = NSHostingView(rootView: CompanionPanelView(model: self).focusEffectDisabled())
            self.panel = panel
        }
        guard let pet, let panel else { return }
        let target = NSPoint(x: pet.frame.maxX - panel.frame.width - 10, y: pet.frame.maxY + 8)
        panel.setFrameOrigin(clamped(target, size: panel.frame.size)); panel.makeKeyAndOrderFront(nil)
        loadApprovalContexts()
        let mouseDown: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        if let monitor = NSEvent.addLocalMonitorForEvents(matching: mouseDown, handler: { [weak self] event in
            if let self, event.window !== self.panel, event.window !== self.pet { self.dismissUsageOrPanel() }
            return event
        }) { panelClickMonitors.append(monitor) }
        if let monitor = NSEvent.addGlobalMonitorForEvents(matching: mouseDown, handler: { [weak self] _ in
            self?.dismissUsageOrPanel()
        }) { panelClickMonitors.append(monitor) }
    }
    func dismissUsageOrPanel() {
        if usage.mode != .closed { usage.dismiss() } else { dismissPanel() }
    }
    func dismissPanel() {
        usage.dismiss()
        clearApprovalContexts()
        for monitor in panelClickMonitors { NSEvent.removeMonitor(monitor) }
        panelClickMonitors.removeAll()
        panel?.orderOut(nil)
    }
    @objc func togglePetVisibility() { setPetVisible(!petVisible) }
    func setPetVisible(_ visible: Bool) {
        if visible { revealPet() }
        else { hidePet() }
    }
    func revealPet() {
        guard let pet else { return }
        let wasVisible = petVisible
        petVisible = true
        guard !petCompacted else { return }
        if !wasVisible { pet.alphaValue = 0 }
        pet.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.5
            pet.animator().alphaValue = 1
        }
    }
    func hidePet() { dismissSpeech(); pet?.orderOut(nil); petVisible = false; dismissPanel() }
    func setPetCompacted(_ compacted: Bool) {
        guard compacted != petCompacted else { return }
        petCompacted = compacted
        if compacted {
            dismissSpeech()
            dismissPanel()
            pet?.orderOut(nil)
        } else if petVisible {
            pet?.alphaValue = 1
            pet?.orderFrontRegardless()
        }
    }
    private func clamped(_ point: NSPoint, size: NSSize) -> NSPoint {
        let screen = NSScreen.screens.first(where: { $0.visibleFrame.intersects(NSRect(origin: point, size: size)) }) ?? NSScreen.main ?? NSScreen.screens[0]
        let frame = screen.visibleFrame
        return NSPoint(x: min(max(point.x, frame.minX + 12), frame.maxX - size.width - 12), y: min(max(point.y, frame.minY + 12), frame.maxY - size.height - 12))
    }
    private func didMove() {
        guard let pet else { return }
        defaults.set(NSStringFromPoint(pet.frame.origin), forKey: "companion.position")
        if speech != nil { positionSpeech() }
        onPetFrameChanged?()
    }
    @discardableResult private func showSpeech(_ candidates: [CompanionItem]) -> Bool {
        guard !candidates.isEmpty, !isMuted, isForeground?() != true, pet?.isVisible == true, panel?.isVisible != true,
              let next = CompanionSpeech((speech?.items ?? []) + candidates) else { return false }
        speech = next
        if speechPanel == nil {
            let bubble = CompanionSpeechPanel(contentRect: NSRect(x: 0, y: 0, width: 248, height: 148), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            bubble.title = DesktopLanguage.text("hi harness 桌宠提醒", "hi harness pet reminder")
            bubble.isOpaque = false; bubble.backgroundColor = .clear; bubble.hasShadow = false
            bubble.level = .floating; bubble.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            bubble.hidesOnDeactivate = false
            bubble.contentView = NSHostingView(rootView: CompanionSpeechView(model: self).focusEffectDisabled())
            speechPanel = bubble
        }
        positionSpeech(); speechPanel?.orderFrontRegardless(); speechHover(false)
        return true
    }
    private func positionSpeech() {
        guard let pet, let bubble = speechPanel, let speech else { return }
        bubble.setContentSize(NSSize(width: 248, height: speech.items.count > 1 ? 116 : 148))
        let frame = (pet.screen ?? NSScreen.main ?? NSScreen.screens[0]).visibleFrame
        speechBelowPet = pet.frame.maxY + bubble.frame.height + 8 > frame.maxY - 12
        let x = min(max(pet.frame.midX - bubble.frame.width + 48, frame.minX + 12), frame.maxX - bubble.frame.width - 12)
        let y = speechBelowPet ? pet.frame.minY - bubble.frame.height - 8 : pet.frame.maxY + 8
        bubble.setFrameOrigin(NSPoint(x: x, y: min(max(y, frame.minY + 12), frame.maxY - bubble.frame.height - 12)))
    }
    func dismissSpeech() {
        speechTask?.cancel(); speechTask = nil; speech = nil; speechPanel?.orderOut(nil)
    }
    func speechHover(_ hovered: Bool) {
        speechTask?.cancel(); speechTask = nil
        guard !hovered, speech != nil else { return }
        speechTask = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: 12_000_000_000) } catch { return }
            self?.dismissSpeech()
        }
    }
    func openSpeech() {
        guard let speech else { return }
        if preview { togglePanel(); return }
        openNotices(speech.items.map(\.key))
    }
    func setPreview(_ scene: String) {
        dismissSpeech()
        ledger = CompanionLedger()
        previewScene = scene; connection = scene == "offline" ? "offline" : "connected"
        runningCount = scene == "working" ? 2 : 0; queuedCount = scene == "working" ? 1 : 0
        activeWork = scene == "working" ? [CompanionWork(id: "preview-work-weekly", title: DesktopLanguage.text("整理周报", "Prepare weekly report"), goalId: "preview-weekly"), CompanionWork(id: "preview-work-todo", title: DesktopLanguage.text("跟进待办", "Follow up on tasks"), goalId: "preview-todo")] : []
        let now = ISO8601DateFormatter().string(from: Date())
        switch scene {
        case "attention":
            items = [CompanionItem(key: "preview-approval", kind: "approval", conversationId: "preview", goalId: nil, runId: nil, approvalId: nil, title: DesktopLanguage.text("需要你确认", "Needs confirmation"), summary: DesktopLanguage.text("会议安排正在等待日历访问授权。查看请求后，决定是否允许。", "Meeting scheduling needs calendar access. Review the request and decide whether to allow it."), createdAt: now, requiresAction: true, systemNotification: true), CompanionItem(key: "preview-result", kind: "result", conversationId: "preview", goalId: nil, runId: nil, approvalId: nil, title: DesktopLanguage.text("周报草稿已准备好", "Weekly report draft is ready"), summary: DesktopLanguage.text("已整理本周的项目进展、风险与下一步安排，等你来看看。", "Review this week’s progress, risks, and next steps."), createdAt: now, requiresAction: false, systemNotification: true)]
        case "result":
            items = [CompanionItem(key: "preview-result", kind: "result", conversationId: "preview", goalId: nil, runId: nil, approvalId: nil, title: DesktopLanguage.text("周报草稿已准备好", "Weekly report draft is ready"), summary: DesktopLanguage.text("已整理本周的项目进展、风险与下一步安排，等你来看看。", "Review this week’s progress, risks, and next steps."), createdAt: now, requiresAction: false, systemNotification: true)]
        case "failed":
            items = [CompanionItem(key: "preview-failed", kind: "failed", conversationId: "preview", goalId: "preview-goal", runId: "preview-run", approvalId: nil, title: DesktopLanguage.text("这次处理没有完成", "This run did not finish"), summary: DesktopLanguage.text("跟进我等着的回复遇到了问题，打开会话查看原因。", "Could not follow up on replies. Open the session for details."), createdAt: now, requiresAction: true, systemNotification: true, sourceLabel: DesktopLanguage.text("Goal：跟进我等着的回复", "Goal: Follow up on replies"))]
        default: items = []
        }
        allItems = items
        if scene == "attention" { dismissPanel(); showSpeech(items) }
    }
}
