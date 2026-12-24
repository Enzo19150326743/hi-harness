import CryptoKit
import Foundation
import UserNotifications

enum CompanionChannel: String {
    case bubble = "companion_bubble"
    case banner = "desktop_notification"
}

// The window owns visibility, reading and the current snapshot. Delivery owns
// channel selection at dispatch, the batch timer and every claim through its receipt.
@MainActor protocol CompanionDeliveryHost: AnyObject {
    var deliveryChannel: CompanionChannel? { get }
    var showNotificationPreviews: Bool { get }
    var notificationError: String { get set }
    func currentDeliveryItem(_ candidate: CompanionItem) -> CompanionItem?
    func showSpeech(_ items: [CompanionItem]) -> Bool
    func recordDelivery(_ items: [CompanionItem], via channel: CompanionChannel)
}

@MainActor final class CompanionDelivery {
    private weak var host: CompanionDeliveryHost?
    private let accounts: DesktopAccounts
    private let identity: String
    private let scope: String
    // A snapshot may still update the list after its presentation opportunity expires.
    // Approval and result work have different lifetimes, as do bubbles and banners.
    private struct Period {
        var all = 0
        var results = 0
        var banners = 0
    }
    private var period = Period()
    private var reading: Period?
    private var bubbles: [CompanionItem] = []
    private var results: [CompanionItem] = []
    private var urgent: [CompanionItem] = []
    private var urgentWorker: Task<Void, Never>?
    private var worker: Task<Void, Never>?
    private var batchDeadline: ContinuousClock.Instant?
    private var scheduledBatch: UUID?
    private var bannerTasks: [UUID: Task<Void, Never>] = [:]

    init(host: CompanionDeliveryHost, accounts: DesktopAccounts, scope: String) {
        self.host = host
        self.accounts = accounts
        self.identity = accounts.identity.revision
        self.scope = scope
    }

    // The feed permits one read at a time, including across reconnects.
    func beginSnapshot() {
        reading = host?.deliveryChannel == nil ? nil : period
    }

    private func permits(_ start: Period, action: Bool, via channel: CompanionChannel) -> Bool {
        start.all == period.all && (action || start.results == period.results) &&
            (channel == .bubble || start.banners == period.banners)
    }

    // Invalidate queued work immediately. Keep claims alive to report their outcome.
    func interrupt() {
        period.all += 1
        reading = nil
        bubbles.removeAll()
        urgent.removeAll()
        cancelBatch()
    }

    func resultsChanged() {
        period.results += 1
        bubbles.removeAll { !$0.requiresAction }
        cancelBatch()
    }

    func bannersChanged() {
        period.banners += 1
        urgent.removeAll()
        cancelBatch()
    }

    private func cancelBatch() {
        results.removeAll()
        batchDeadline = nil
        if let scheduledBatch {
            bannerTasks.removeValue(forKey: scheduledBatch)?.cancel()
            self.scheduledBatch = nil
        }
    }

    func close() {
        interrupt()
        host = nil
        worker?.cancel()
        urgentWorker?.cancel()
        for task in bannerTasks.values { task.cancel() }
        bannerTasks.removeAll()
    }

    private var active: Bool { host != nil && accounts.identity.revision == identity }

    func receive(_ fresh: [CompanionItem]) {
        let start = reading
        reading = nil
        guard active, let start, !fresh.isEmpty, let channel = host?.deliveryChannel else { return }
        let candidates = fresh.filter { permits(start, action: $0.requiresAction, via: channel) }
            .compactMap { host?.currentDeliveryItem($0) }
        switch channel {
        case .bubble:
            enqueueBubbles(candidates.filter(\.canShowBubble))
        case .banner:
            let eligible = candidates.filter(\.systemNotification)
            results.append(contentsOf: eligible.filter { !$0.requiresAction })
            scheduleBatch()
            // Local approvals are independent of any in-flight reply delivery.
            urgent.append(contentsOf: eligible.filter(\.requiresAction))
            guard !urgent.isEmpty, urgentWorker == nil else { return }
            urgentWorker = Task { [weak self] in
                guard let self else { return }
                defer { self.urgentWorker = nil }
                while self.active, !self.urgent.isEmpty {
                    let batch = self.urgent
                    self.urgent.removeAll()
                    await self.presentBanner(batch, action: true)
                }
            }
        }
    }

    private func enqueueBubbles(_ candidates: [CompanionItem]) {
        let local = candidates.filter { $0.outputRequestId == nil }
        if !local.isEmpty, host?.showSpeech(local) == true { host?.recordDelivery(local, via: .bubble) }
        bubbles.append(contentsOf: candidates.filter { $0.outputRequestId != nil })
        guard !bubbles.isEmpty, worker == nil else { return }
        worker = Task { [weak self] in
            guard let self else { return }
            defer { self.worker = nil }
            while self.active, !self.bubbles.isEmpty {
                let next = self.bubbles.removeFirst()
                await self.presentBubble(next)
            }
        }
    }

    private func scheduleBatch() {
        guard active, !results.isEmpty, scheduledBatch == nil else { return }
        // Start the window at arrival, independent of previous claims and receipts.
        // Allow one overlapping batch, retaining the original deadline under load.
        let deadline = batchDeadline ?? ContinuousClock.now.advanced(by: .seconds(5))
        batchDeadline = deadline
        guard bannerTasks.count < 2 else { return }
        let id = UUID()
        scheduledBatch = id
        bannerTasks[id] = Task { [weak self] in
            do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            guard let self, self.active, self.scheduledBatch == id else { return }
            self.scheduledBatch = nil
            self.batchDeadline = nil
            let items = self.results.compactMap { self.host?.currentDeliveryItem($0) }
            self.results = []
            switch self.host?.deliveryChannel {
            case .bubble: self.enqueueBubbles(items.filter(\.canShowBubble))
            case .banner: await self.presentBanner(items, action: false)
            case nil: break
            }
            self.bannerTasks[id] = nil
            self.scheduleBatch()
        }
    }

    private struct Claim {
        let item: CompanionItem
        let deliveryID: String?
    }

    private struct ClaimReply: Decodable {
        private enum CodingKeys: String, CodingKey { case deliveryId, preview }
        let deliveryId: String
        let hasPreview: Bool
        let preview: String?

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            deliveryId = try fields.decode(String.self, forKey: .deliveryId)
            // Keep the receipt ID even if the supplied preview cannot be decoded.
            hasPreview = fields.contains(.preview)
            preview = try? fields.decode(String.self, forKey: .preview)
        }
    }

    private func claim(_ candidate: CompanionItem, channel: CompanionChannel) async -> Claim? {
        guard active, var item = host?.currentDeliveryItem(candidate) else { return nil }
        if channel == .banner && !item.systemNotification { return nil }
        guard let request = item.outputRequestId else { return Claim(item: item, deliveryID: nil) }
        guard item.outputChannels?.contains(channel.rawValue) == true else { return nil }
        do {
            let (data, _) = try await accounts.requestData("/v1/outputs/\(request)/claim", post: true,
                body: ["channelId": channel.rawValue], timeout: 30)
            let reply = try JSONDecoder().decode(ClaimReply.self, from: data)
            guard !reply.deliveryId.isEmpty else { return nil }
            if reply.hasPreview {
                guard let preview = reply.preview else {
                    await report(Claim(item: item, deliveryID: reply.deliveryId), .failed)
                    return nil
                }
                item.summary = preview
            }
            return Claim(item: item, deliveryID: reply.deliveryId)
        } catch {
            // A claim with an unknown outcome must never be replayed on another channel.
            return nil
        }
    }

    private enum Outcome: String {
        case accepted, failed
        case unknown = "unknown_outcome"
    }

    private func report(_ claim: Claim, _ outcome: Outcome) async {
        guard active, let request = claim.item.outputRequestId, let id = claim.deliveryID else { return }
        do {
            _ = try await accounts.request("/v1/outputs/\(request)/receipt", post: true,
                body: ["deliveryId": id, "state": outcome.rawValue], timeout: 8)
        } catch {
            // The server retains unknown_outcome. Do not repeat the presentation.
        }
    }

    private func presentBubble(_ candidate: CompanionItem) async {
        let start = period
        guard host?.deliveryChannel == .bubble,
              let claimed = await claim(candidate, channel: .bubble), active else { return }
        // Claiming consumes outputChannels. Recheck identity and unread state,
        // never require a second opportunity to claim the same output.
        let shown = permits(start, action: candidate.requiresAction, via: .bubble) &&
            host?.deliveryChannel == .bubble &&
            host?.currentDeliveryItem(claimed.item) != nil && host?.showSpeech([claimed.item]) == true
        if shown { host?.recordDelivery([claimed.item], via: .bubble) }
        await report(claimed, shown ? .accepted : .failed)
    }

    private func presentBanner(_ candidates: [CompanionItem], action: Bool) async {
        let start = period
        func eligible() -> Bool {
            active && permits(start, action: action, via: .banner) && host?.deliveryChannel == .banner
        }
        guard !candidates.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard eligible() else { return }
        guard settings.authorizationStatus == .authorized else {
            host?.notificationError = DesktopLanguage.text("系统通知未允许，请到系统设置 → 通知中检查当前 hi harness 应用。", "System notifications aren’t allowed. Check hi harness in System Settings → Notifications.")
            return
        }
        var claims: [Claim] = []
        for item in candidates {
            guard eligible() else { break }
            if let entry = await claim(item, channel: .banner) { claims.append(entry) }
        }
        guard active else { return }
        let live = claims.filter {
            eligible() && host?.currentDeliveryItem($0.item) != nil
        }.map(\.item)
        let shown = Set(live.map(\.key))
        let outcome = live.isEmpty ? Outcome.failed : await postBanner(live)
        for entry in claims {
            await report(entry, shown.contains(entry.item.key) ? outcome : .failed)
        }
    }

    private func postBanner(_ items: [CompanionItem]) async -> Outcome {
        let center = UNUserNotificationCenter.current()
        let content = UNMutableNotificationContent()
        (content.title, content.body) = noticeText(items)
        content.threadIdentifier = scope
        let keys = items.map(\.key)
        content.userInfo = ["scope": scope, "keys": keys]
        let keyHash = SHA256.hash(data: Data(keys.sorted().joined(separator: "\n").utf8)).map { String(format: "%02x", $0) }.joined()
        let identifier = scope + ":" + keyHash
        do {
            try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
            guard active else {
                center.removeDeliveredNotifications(withIdentifiers: [identifier])
                return .accepted
            }
            host?.recordDelivery(items, via: .banner)
            return .accepted
        } catch {
            if active { host?.notificationError = DesktopLanguage.text("无法确认系统通知已送达，事项仍保留在伙伴面板。", "Delivery is unconfirmed. The task remains in Pet messages.") }
            return .unknown
        }
    }

    private func noticeText(_ candidates: [CompanionItem]) -> (String, String) {
        let item = candidates[0]
        if candidates.count > 1 {
            return (item.requiresAction ? DesktopLanguage.text("有 \(candidates.count) 件事需要你处理", "\(candidates.count) items need your attention") : DesktopLanguage.text("有 \(candidates.count) 项回复已准备好", "\(candidates.count) replies are ready"), DesktopLanguage.text("打开 hi harness 查看全部事项。", "Open hi harness to view all tasks."))
        }
        if host?.showNotificationPreviews == true { return (item.displayTitle, String(item.displaySummary.prefix(160))) }
        let titles = ["approval": DesktopLanguage.text("有一项请求等待你确认", "A request needs your confirmation"), "unknown": DesktopLanguage.text("有一项执行结果需要核对", "A run result needs review"), "failed": DesktopLanguage.text("有一项请求未能完成", "A request did not complete"), "result": DesktopLanguage.text("你等待的回复已准备好", "The reply you’re waiting for is ready")]
        return (titles[item.kind] ?? DesktopLanguage.text("有新消息", "New message"), DesktopLanguage.text("打开 hi harness 查看详情。", "Open hi harness for details."))
    }
}
