import Foundation
import SystemConfiguration

/// One channel per signed-in desktop. A reconnect never replays device input.
@MainActor final class ComputerUseConnection {
    private let session: URLSession
    private var socket: URLSessionWebSocketTask?
    private var reader: Task<Void, Never>?
    private var expiry: Task<Void, Never>?
    private var running: (id: String, task: Task<Void, Never>)?
    private var executor: ComputerUseExecutor?
    private var draining: Task<Void, Error>?

    init(session: URLSession) { self.session = session }

    static var installed: Bool {
        guard let directory = Bundle.main.privateFrameworksURL else { return false }
        return FileManager.default.fileExists(atPath: directory.appendingPathComponent("libcua_driver_sdk.dylib").path)
            && FileManager.default.isExecutableFile(atPath: Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/cua-driver").path)
    }

    static func endpoint(_ service: String, descriptor: Bool) -> URL? {
        guard var url = URLComponents(string: service),
              let host = url.host, !host.isEmpty, url.path.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
        switch url.scheme {
        case "http" where ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host): url.scheme = "ws"
        // Gateway authenticates the descriptor token against the paired desktop grant.
        case "https" where descriptor: url.scheme = "wss"
        default: return nil
        }
        url.path = "/v1/devices/executor"
        return url.url
    }

    func open(service: String, token: String, agentId: String, descriptor: Bool, isCurrent: @escaping () -> Bool) {
        guard reader == nil, isCurrent(), !token.isEmpty, token.utf16.count <= 8192,
              !agentId.isEmpty, agentId.utf16.count <= 160,
              let url = Self.endpoint(service, descriptor: descriptor) else { return }
        reader = Task { [weak self] in
            var delay = 1
            while let self, isCurrent(), !Task.isCancelled {
                let current = self.session.webSocketTask(with: url)
                current.maximumMessageSize = 16 * 1024
                self.socket = current
                current.resume()
                do {
                    try await self.serve(current, token: token, agentId: agentId, isCurrent: isCurrent)
                    if self.socket === current { self.disconnect() }
                    return
                } catch {
                    guard self.socket === current else { return }
                    self.disconnect()
                    guard current.closeCode != .policyViolation, isCurrent() else { return }
                    if current.countOfBytesReceived > 0 { delay = 1 }
                    do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                    delay = min(30, delay * 2)
                }
            }
        }
    }

    private func serve(_ current: URLSessionWebSocketTask, token: String, agentId: String,
                       isCurrent: @escaping () -> Bool) async throws {
        expiry = Task {
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            current.cancel()
        }
        let name = (SCDynamicStoreCopyComputerName(nil, nil) as String? ?? "Mac")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let safeName = !name.isEmpty && name.utf16.count <= 128 && name.rangeOfCharacter(from: .controlCharacters) == nil
        try await Self.send(["version": 1, "type": "auth", "token": token, "agentId": agentId,
                             "adapter": "hi-cua", "platform": "macos", "name": safeName ? name : "Mac"], to: current)
        var ready = false
        while !Task.isCancelled {
            guard case .string(let text) = try await current.receive(),
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
                  let version = frame["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
                  socket === current, isCurrent(), !Task.isCancelled else { return }
            if !ready {
                guard frame.count == 2, frame["type"] as? String == "ready" else { return }
                expiry?.cancel()
                ready = true
            } else if frame.count == 2, let id = frame["cancel"] as? String {
                if running?.id == id { release() }
            } else {
                guard frame.count == 3, let id = frame["id"] as? String, UUID(uuidString: id) != nil,
                      let action = frame["action"] as? [String: Any], running == nil else { return }
                execute(id, action, socket: current, isCurrent: isCurrent)
            }
        }
    }

    private func execute(_ id: String, _ action: [String: Any], socket: URLSessionWebSocketTask,
                         isCurrent: @escaping () -> Bool) {
        let releasing = action.count == 1 && action["type"] as? String == "release"
        if releasing { release() }
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(90)) } catch { return }
            if self?.socket === socket { self?.release() }
        }
        let task = Task { [weak self] in
            guard let self else { return }
            let drained = await self.draining?.result
            guard self.socket === socket, isCurrent(), !Task.isCancelled else { return }
            self.draining = nil
            let result: [String: Any]
            do {
                try drained?.get()
                if releasing {
                    result = ["ok": true]
                } else {
                    let executor = try self.executor ?? ComputerUseExecutor(restriction: ProcessInfo.processInfo.environment["HH_CUA_APPS"])
                    self.executor = executor
                    result = try await executor.execute(action)
                }
            } catch let error as ComputerUseError {
                result = ["ok": false, "error": error.code]
            } catch {
                result = ["ok": false, "error": "execution_failed"]
            }
            guard self.socket === socket, !Task.isCancelled, isCurrent() else { return }
            self.running = nil
            do {
                try await Self.send(["version": 1, "id": id, "result": result], to: socket)
            } catch {
                socket.cancel()
            }
        }
        running = (id, task)
    }

    private static func send(_ frame: [String: Any], to socket: URLSessionWebSocketTask) async throws {
        let data = try JSONSerialization.data(withJSONObject: frame, options: .withoutEscapingSlashes)
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }

    private func release() {
        expiry?.cancel()
        expiry = nil
        let active = running?.task
        running = nil
        active?.cancel()
        guard let executor else { return }
        self.executor = nil
        executor.cancel()
        // SDK cancellation is asynchronous. Fence both the release reply and the next turn.
        draining = Task {
            await active?.value
            try await executor.shutdown()
        }
    }

    private func disconnect() {
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        release()
    }

    func close() {
        reader?.cancel()
        reader = nil
        disconnect()
    }
}
