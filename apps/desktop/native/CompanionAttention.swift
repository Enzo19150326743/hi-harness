import Foundation

// One feed per authenticated identity. Socket reconnects invalidate only this
// feed's work. A read that started before a disconnect cannot publish a baseline.
@MainActor final class CompanionAttention {
    enum Event {
        case reading
        case snapshot(CompanionSnapshot)
        case disconnected
        case signedOut
    }

    private let accounts: DesktopAccounts
    private let identity: String
    private let config: CollectorConfig
    private let emit: (Event) -> Void
    private let transport = LocalTransport()
    private lazy var sync = DesktopSync(session: transport.session)
    private var interval = UUID()
    private var closed = false
    private var subscribed = false
    private var read: Task<Void, Never>?
    private var refreshPending = false
    private var coalescing: Task<Void, Never>?
    private var reconnect: Task<Void, Never>?
    private var retrySeconds = 1

    init(accounts: DesktopAccounts, config: CollectorConfig, emit: @escaping (Event) -> Void) {
        self.accounts = accounts
        self.identity = accounts.identity.revision
        self.config = config
        self.emit = emit
    }

    private var active: Bool { !closed && accounts.identity.revision == identity }

    private func endInterval() {
        interval = UUID()
        read?.cancel()
        read = nil
        refreshPending = false
        coalescing?.cancel()
        coalescing = nil
        sync.close()
        subscribed = false
    }

    func close() {
        guard !closed else { return }
        closed = true
        endInterval()
        reconnect?.cancel()
        reconnect = nil
        transport.session.invalidateAndCancel()
    }

    private func signedOut() {
        close()
        emit(.signedOut)
    }

    // A command (e.g. approval) can request a refresh immediately. An
    // invalidation received during a read reserves at most one follow-up.
    func refresh() {
        guard active, reconnect == nil else { return }
        coalescing?.cancel()
        coalescing = nil
        guard read == nil else { refreshPending = true; return }
        let current = interval
        read = Task { [weak self] in
            guard let self, self.active, self.interval == current else { return }
            do {
                self.emit(.reading)
                let (data, _) = try await self.accounts.requestData("/v1/notifications", post: false)
                guard self.active, self.interval == current else { return }
                let snapshot = try JSONDecoder().decode(CompanionSnapshot.self, from: data)
                if !self.subscribed {
                    guard let credential = try self.accounts.identity.current() else { self.signedOut(); return }
                    self.subscribe(credential, cursor: snapshot.cursor)
                }
                self.read = nil
                self.emit(.snapshot(snapshot))
                if self.refreshPending {
                    self.refreshPending = false
                    self.refresh()
                }
            } catch {
                guard self.active, self.interval == current else { return }
                if let failure = error as? BridgeError, failure.code == "unauthenticated" {
                    self.signedOut()
                } else {
                    self.disconnect()
                }
            }
        }
    }

    private func subscribe(_ credential: DesktopCredential, cursor: String) {
        let current = interval
        var url = URLComponents(url: CollectorApp.request(config, "/v1/sync").url!, resolvingAgainstBaseURL: false)!
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        subscribed = true
        sync.open(id: current.uuidString, url: url.url!, token: credential.token, agentId: credential.agentId, cursor: cursor) { [weak self] event in
            guard let self, self.active, self.interval == current else { return }
            if event["type"] as? String == "close" { self.disconnect(); return }
            guard let message = event["event"] as? [String: Any] else { return }
            switch message["type"] as? String {
            case "ready":
                self.retrySeconds = 1
            case "invalidate", "snapshot":
                self.scheduleRefresh()
            case "error":
                if message["code"] as? String == "unauthenticated" { self.signedOut() }
                else { self.disconnect() }
            default: break
            }
        }
    }

    private func scheduleRefresh() {
        guard coalescing == nil else { return }
        coalescing = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(700)) } catch { return }
            self?.coalescing = nil
            self?.refresh()
        }
    }

    private func disconnect() {
        endInterval()
        let delay = retrySeconds
        retrySeconds = min(30, delay * 2)
        reconnect = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            self?.reconnect = nil
            self?.refresh()
        }
        emit(.disconnected)
    }
}
