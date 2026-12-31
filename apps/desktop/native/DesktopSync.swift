import Foundation
import Darwin

func isAllowedPlaintextGatewayHost(_ rawHost: String) -> Bool {
    let trimmed = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !trimmed.isEmpty else { return false }
    let host = trimmed.hasPrefix("[") && trimmed.hasSuffix("]")
        ? String(trimmed.dropFirst().dropLast())
        : trimmed
    if host == "localhost" {
        return true
    }
    if host.hasSuffix(".local") || host.hasSuffix(".lan") || host.hasSuffix(".internal") {
        return true
    }

    // Strict IPv4 check via inet_pton; reject leading-zero octets (octal ambiguity).
    let ipv4Parts = host.split(separator: ".", omittingEmptySubsequences: false)
    if ipv4Parts.count == 4 {
        let validDecimal = ipv4Parts.allSatisfy { part in
            !part.isEmpty && part.allSatisfy(\.isASCII) && part.allSatisfy(\.isNumber) &&
            !(part.count > 1 && part.hasPrefix("0"))
        }
        guard validDecimal else { return false }
        var addr4 = in_addr()
        if inet_pton(AF_INET, host, &addr4) == 1 {
            let value = UInt32(bigEndian: addr4.s_addr)
            let a = UInt8((value >> 24) & 0xff)
            let b = UInt8((value >> 16) & 0xff)
            if a == 127 || a == 10 { return true }
            if a == 172 && (16...31).contains(b) { return true }
            if a == 192 && b == 168 { return true }
            if a == 100 && (64...127).contains(b) { return true }
            if a == 169 && b == 254 { return true }
            return false
        }
        return false
    }

    // Strict IPv6 check via inet_pton (::1 loopback, fc00::/7 ULA, fe80::/10 link-local).
    if host.contains(":") {
        var addr6 = in6_addr()
        if inet_pton(AF_INET6, host, &addr6) == 1 {
            let bytes = withUnsafeBytes(of: &addr6) { Array($0) }
            guard bytes.count == 16 else { return false }
            let isLoopback = bytes[0..<15].allSatisfy { $0 == 0 } && bytes[15] == 1
            let isULA = (bytes[0] & 0xfe) == 0xfc
            let isLinkLocal = bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80
            return isLoopback || isULA || isLinkLocal
        }
        return false
    }
    return false
}

final class LocalTransport: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var _session: URLSession?
    private var _directSession: URLSession?

    var session: URLSession {
        lock.lock()
        defer { lock.unlock() }
        if let existing = _session { return existing }
        let created = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        _session = created
        return created
    }

    var directSession: URLSession {
        lock.lock()
        defer { lock.unlock() }
        if let existing = _directSession { return existing }
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        let created = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        _directSession = created
        return created
    }

    func session(for url: URL?) -> URLSession {
        if let host = url?.host, isAllowedPlaintextGatewayHost(host) {
            return directSession
        }
        return session
    }

    // Bound both total time and decoded bytes, including chunked or compressed responses.
    func boundedData(_ request: URLRequest, limit: Int, includeErrorBody: Bool = false) async throws -> (Data, URLResponse) {
        let configuration = session(for: request.url).configuration
        configuration.timeoutIntervalForResource = request.timeoutInterval
        let bounded = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        defer { bounded.invalidateAndCancel() }
        let (bytes, response) = try await bounded.bytes(for: request)
        if !includeErrorBody, let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            return (Data(), response)
        }
        var body = Data()
        for try await byte in bytes {
            guard body.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            body.append(byte)
        }
        return (body, response)
    }

    func invalidateAndCancel() {
        lock.lock()
        let regular = _session
        let direct = _directSession
        _session = nil
        _directSession = nil
        lock.unlock()
        regular?.invalidateAndCancel()
        direct?.invalidateAndCancel()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

// One scoped connection per WebView. JS owns replay cursors; credentials never cross the bridge.
@MainActor final class DesktopSync {
    private let transport: LocalTransport
    private var id: String?
    private var socket: URLSessionWebSocketTask?
    private var watchdog: Task<Void, Never>?
    private var ready = false
    private var lastFrame = ContinuousClock.now
    private var reader: Task<Void, Never>?
    init(transport: LocalTransport) { self.transport = transport }

    func open(id: String, url: URL, token: String, agentId: String?, cursor: String?, emit: @escaping ([String: Any]) async throws -> Void) {
        close()
        self.id = id
        let current = transport.session(for: url).webSocketTask(with: URLRequest(url: url, timeoutInterval: 10))
        current.maximumMessageSize = 16 * 1024 * 1024
        socket = current
        current.resume()
        ready = false
        lastFrame = .now
        watchdog = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
                guard let self, self.socket === current else { return }
                if !self.ready || self.lastFrame.duration(to: .now) >= .seconds(20) {
                    current.cancel(with: .goingAway, reason: nil)
                    return
                }
                current.sendPing { error in
                    if error != nil { current.cancel(with: .goingAway, reason: nil) }
                    else { Task { @MainActor [weak self] in
                        if self?.socket === current { self?.lastFrame = .now }
                    } }
                }
            }
        }
        reader = Task { [weak self] in
            do {
                var auth: [String: Any] = ["type": "auth", "token": token, "mode": "invalidate"]
                if let agentId { auth["agentId"] = agentId }
                if let cursor { auth["cursor"] = cursor }
                let data = try JSONSerialization.data(withJSONObject: auth)
                try await current.send(.string(String(decoding: data, as: UTF8.self)))
                while !Task.isCancelled {
                    let message = try await current.receive()
                    guard self?.id == id, !Task.isCancelled else { return }
                    self?.lastFrame = .now
                    let bytes: Data
                    switch message {
                    case .string(let text): bytes = Data(text.utf8)
                    case .data(let data): bytes = data
                    @unknown default: throw URLError(.cannotParseResponse)
                    }
                    let event = try JSONSerialization.jsonObject(with: bytes)
                    if (event as? [String: Any])?["type"] as? String == "ready" { self?.ready = true }
                    try await emit(["id": id, "type": "message", "event": event])
                }
            } catch {
                guard self?.id == id, !Task.isCancelled else { return }
                // No transport error details, URLs or credentials are exposed to the page.
                try? await emit(["id": id, "type": "close"])
                self?.close(id: id)
            }
        }
    }
    func ping(id: String) async throws {
        guard self.id == id, let socket else { return }
        try await socket.send(.string("{\"type\":\"ping\"}"))
    }
    func close(id: String? = nil) {
        if let id, self.id != id { return }
        self.id = nil
        watchdog?.cancel(); watchdog = nil
        reader?.cancel(); reader = nil
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
    }
}
