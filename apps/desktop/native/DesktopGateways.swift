import AppKit
import Darwin
import Foundation

// Each window owns the login flows it started. WebView teardown does not run React cleanup.
@MainActor final class GatewayLogins {
    private var flows: [String: String] = [:]
    private var starting = 0
    private var drained: CheckedContinuation<Void, Never>?

    func start(path: String, request: () async throws -> Any) async throws -> Any {
        starting += 1
        defer {
            starting -= 1
            if starting == 0 { drained?.resume(); drained = nil }
        }
        let result = try await request()
        if let value = result as? [String: Any], value["phase"] as? String == "waiting",
           let flow = value["flowId"] as? String {
            flows[String(path.prefix(while: { $0 != "?" }))] = flow
        }
        return result
    }

    func retire(cancel: (String, String) async -> Void) async {
        if starting > 0 { await withCheckedContinuation { drained = $0 } }
        for (path, flow) in flows { await cancel(path, flow) }
        flows.removeAll()
    }
}

func normalizeGatewayURL(_ raw: String) throws -> String {
    var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while text.hasSuffix("/") { text.removeLast() }
    guard let components = URLComponents(string: text),
          let rawScheme = components.scheme,
          let rawHost = components.host, !rawHost.isEmpty,
          components.path.isEmpty, !text.hasSuffix(":"),
          (1...65535).contains(components.port ?? 443),
          components.query == nil,
          components.fragment == nil,
          components.user == nil,
          components.password == nil else {
        throw BridgeError(code: "invalid_gateway_url")
    }
    let scheme = rawScheme.lowercased()
    let host = rawHost.lowercased()
    guard scheme == "https" || (scheme == "http" && isAllowedPlaintextGatewayHost(host)) else {
        throw BridgeError(code: "invalid_gateway_url")
    }
    var normalized = URLComponents()
    normalized.scheme = scheme
    normalized.host = host
    normalized.port = components.port
    guard let result = normalized.string, !result.isEmpty else {
        throw BridgeError(code: "invalid_gateway_url")
    }
    return result
}

struct SavedGatewayProfile: Codable, Equatable {
    let id: String
    var name: String
    var url: String
    var token: String
    var agentId: String?
    var createdAt: String
    var updatedAt: String
}

private struct GatewayRegistryFile: Codable, Equatable {
    var version: Int = 1
    var activeId: String?
    var items: [SavedGatewayProfile] = []
}

enum DesktopGateways {
    static let localId = "local"
    private static let fileName = "gateways.json"
    private static let iso = ISO8601DateFormatter()
    private static let maxStatusBytes = 65_536

    private static func storeURL(in directory: URL) -> URL {
        directory.appendingPathComponent(fileName)
    }

    private static func loadStoreStrict(in directory: URL) throws -> GatewayRegistryFile {
        let file = storeURL(in: directory)
        do {
            let data = try Data(contentsOf: file)
            return try JSONDecoder().decode(GatewayRegistryFile.self, from: data)
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
            return GatewayRegistryFile()
        } catch let error as NSError where error.domain == NSPOSIXErrorDomain && error.code == Int(ENOENT) {
            return GatewayRegistryFile()
        } catch {
            throw BridgeError(code: "gateway_store_corrupt")
        }
    }

    private static func saveStore(_ store: GatewayRegistryFile, in directory: URL) throws {
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(store)
        let file = storeURL(in: directory)
        let temporary = directory.appendingPathComponent(".\(fileName).\(UUID().uuidString).tmp")
        let fd = Darwin.open(temporary.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard fd >= 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        defer { _ = Darwin.unlink(temporary.path) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        try handle.write(contentsOf: data)
        try handle.synchronize()
        try handle.close()
        guard Darwin.rename(temporary.path, file.path) == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
    }

    static func rollback(in directory: URL) throws -> () throws -> Void {
        let previous = try loadStoreStrict(in: directory)
        return { try saveStore(previous, in: directory) }
    }

    private static func validateAgentId(_ raw: String?) throws -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        guard trimmed.range(of: "^[a-zA-Z0-9_.:-]{1,160}$", options: .regularExpression) != nil else {
            throw BridgeError(code: "invalid_request")
        }
        return trimmed
    }

    private static func sanitizeStatusPayload(_ data: Data) -> [String: Any] {
        guard data.count <= maxStatusBytes,
              let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return [:]
        }
        var result: [String: Any] = [:]
        if let protocolVersion = raw["protocolVersion"] as? Int, let value = raw["protocolVersion"] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() {
            result["protocolVersion"] = protocolVersion
        }
        if let execution = raw["execution"] as? String {
            result["execution"] = execution
        }
        if let persistence = raw["persistence"] as? String {
            result["persistence"] = persistence
        }
        if let runtimeMode = raw["runtimeMode"] as? String {
            result["runtimeMode"] = runtimeMode
        }
        if let caps = raw["capabilities"] as? [String: Any] {
            var safeCaps: [String: Any] = [:]
            if let providers = caps["modelProviders"] as? Bool { safeCaps["modelProviders"] = providers }
            result["capabilities"] = safeCaps
        }
        return result
    }

    static func configuration(for profile: SavedGatewayProfile, in directory: URL) throws -> CollectorConfig {
        let connection = RuntimeConnection(
            url: profile.url,
            token: profile.token,
            agentId: profile.agentId,
            connectionId: nil,
            deviceId: nil
        )
        let config = try connection.configuration(in: directory.appendingPathComponent("connections", isDirectory: true))
        try CollectorApp.validate(config)
        return config
    }

    static func activeRemoteConfig(in directory: URL) -> (profile: SavedGatewayProfile, config: CollectorConfig)? {
        guard let store = try? loadStoreStrict(in: directory),
              let activeId = store.activeId, activeId != localId,
              let profile = store.items.first(where: { $0.id == activeId }),
              let config = try? configuration(for: profile, in: directory) else {
            return nil
        }
        return (profile, config)
    }

    static func list(
        in directory: URL,
        currentConfig: CollectorConfig?,
        hasLocalRuntime: Bool,
        connectionOverride: Bool,
        fileConnection: CollectorConfig? = nil
    ) throws -> [String: Any] {
        let store = try loadStoreStrict(in: directory)
        let matched = currentConfig.flatMap { currentConfig in store.items.first {
            $0.id == store.activeId && $0.url == currentConfig.url && $0.token == currentConfig.token && $0.agentId == currentConfig.agentId
        } }
        let activeId: String
        let activeName: String
        let activeUrl = currentConfig?.url ?? ""
        if currentConfig == nil {
            activeId = ""
            activeName = ""
        } else if connectionOverride {
            activeId = "connection"
            activeName = (URL(string: activeUrl)?.host ?? activeUrl)
        } else if let matched {
            activeId = matched.id
            activeName = matched.name
        } else if hasLocalRuntime && (store.activeId == nil || store.activeId == localId) {
            activeId = localId
            activeName = DesktopLanguage.text("本机 Gateway", "Local Gateway")
        } else {
            activeId = "connection"
            activeName = URL(string: activeUrl)?.host ?? activeUrl
        }
        var items: [[String: Any]] = store.items.map { item in
            var entry: [String: Any] = [
                "id": item.id,
                "name": item.name,
                "url": item.url,
                "hasToken": !item.token.isEmpty,
                "isActive": item.id == activeId,
                "updatedAt": item.updatedAt,
            ]
            if let agentId = item.agentId { entry["agentId"] = agentId }
            return entry
        }
        // The renderer already synthesizes the active connection. Never export the file token.
        if let fileConnection, activeId != "connection" {
            items.insert(["id": "connection", "name": URL(string: fileConnection.url)?.host ?? fileConnection.url,
                          "url": fileConnection.url, "isActive": false], at: 0)
        }
        return [
            "activeId": activeId,
            "activeName": activeName,
            "activeUrl": activeUrl,
            "hasLocalRuntime": hasLocalRuntime,
            "connectionOverride": connectionOverride,
            "items": items,
        ]
    }

    static func test(
        input: [String: Any],
        in directory: URL,
        transport: LocalTransport
    ) async throws -> [String: Any] {
        guard let rawUrl = input["url"] as? String else { throw BridgeError(code: "invalid_request") }
        let normalizedUrl = try normalizeGatewayURL(rawUrl)
        let agentId = try validateAgentId(input["agentId"] as? String)
        let providedToken = (input["token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let stored = try (input["id"] as? String).flatMap { id in
            try loadStoreStrict(in: directory).items.first { $0.id == id && $0.url == normalizedUrl }
        }
        let token = providedToken.isEmpty ? stored?.token ?? "" : providedToken
        let targetAgent = stored?.agentId ?? agentId
        guard token.count >= 16, token.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw BridgeError(code: "invalid_token")
        }
        guard let endpoint = URL(string: normalizedUrl + "/v1/status") else {
            throw BridgeError(code: "invalid_gateway_url")
        }
        var request = URLRequest(url: endpoint, timeoutInterval: 8)
        request.httpMethod = "GET"
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        if let targetAgent {
            request.setValue(targetAgent, forHTTPHeaderField: "X-Agent-Id")
        }
        let started = ContinuousClock.now
        do {
            let (data, response) = try await transport.boundedData(request, limit: maxStatusBytes)
            let elapsed = started.duration(to: .now).components
            let latencyMs = Int(elapsed.seconds * 1000 + elapsed.attoseconds / 1_000_000_000_000_000)
            guard let http = response as? HTTPURLResponse else {
                return ["ok": false, "latencyMs": latencyMs, "error": "unreachable"]
            }
            if http.statusCode == 401 || http.statusCode == 403 {
                return ["ok": false, "latencyMs": latencyMs, "statusCode": http.statusCode, "error": "unauthenticated"]
            }
            guard (200..<300).contains(http.statusCode) else {
                return ["ok": false, "latencyMs": latencyMs, "statusCode": http.statusCode, "error": "gateway_http_\(http.statusCode)"]
            }
            var status = sanitizeStatusPayload(data)
            guard status["protocolVersion"] as? Int == 1, let execution = status["execution"] as? String, ["unconfigured", "debug_echo", "external"].contains(execution),
                  let persistence = status["persistence"] as? String, ["sqlite", "injected"].contains(persistence) else {
                return ["ok": false, "error": "invalid_protocol"]
            }
            guard await verifySync(endpoint, token: token, agentId: targetAgent, transport: transport) else {
                return ["ok": false, "error": "sync_failed", "latencyMs": latencyMs]
            }
            if input["quick"] as? Bool != true {
                let base = request
                async let installations = details(base, "/v1/harness-installations", transport)
                async let codex = details(base, "/v1/harness-installations/codex?view=selected", transport)
                async let models = details(base, "/v1/model-configurations", transport)
                async let codexProfiles = details(base, "/v1/runtime-profiles?kind=codex&view=selection", transport)
                async let agyProfiles = details(base, "/v1/runtime-profiles?kind=antigravity&view=selection", transport)
                for fields in await [installations, codex, models, codexProfiles, agyProfiles] {
                    status.merge(fields) { _, value in value }
                }
            }
            return [
                "ok": true,
                "latencyMs": latencyMs,
                "statusCode": http.statusCode,
                "status": status,
            ]
        } catch let error as URLError where error.code == .dataLengthExceedsMaximum {
            return ["ok": false, "error": "invalid_protocol"]
        } catch {
            let elapsed = started.duration(to: .now).components
            let latencyMs = Int(elapsed.seconds * 1000 + elapsed.attoseconds / 1_000_000_000_000_000)
            return ["ok": false, "latencyMs": latencyMs, "error": (error as? URLError)?.code == .timedOut ? "timeout" : "unreachable"]
        }
    }

    private static func details(_ base: URLRequest, _ path: String, _ transport: LocalTransport) async -> [String: Bool] {
        var request = base
        guard let url = URL(string: path, relativeTo: base.url)?.absoluteURL else { return [:] }
        request.url = url
        request.timeoutInterval = 4
        guard let (body, response) = try? await transport.boundedData(request, limit: maxStatusBytes),
              (response as? HTTPURLResponse)?.statusCode == 200, body.count <= maxStatusBytes,
              let json = try? JSONSerialization.jsonObject(with: body) else { return [:] }
        if let profiles = json as? [[String: Any]], path.hasPrefix("/v1/runtime-profiles?") {
            let key = path.contains("kind=codex") ? "codexReady" : "antigravityReady"
            return [key: profiles.contains { $0["availability"] as? String == "ready" }]
        }
        if let models = json as? [Any], path == "/v1/model-configurations" {
            return ["modelsConfigured": !models.isEmpty]
        }
        guard let info = json as? [String: Any] else { return [:] }
        var flags: [String: Bool] = [:]
        for key in ["codex", "antigravity"] { flags[key] = info[key] as? Bool }
        if let state = info["loginStatus"] as? String, state != "unknown" {
            flags["loginRequired"] = state == "signedOut"
        }
        return flags
    }

    private static func verifySync(_ endpoint: URL, token: String, agentId: String?, transport: LocalTransport) async -> Bool {
        guard var parts = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) else { return false }
        parts.scheme = parts.scheme == "https" ? "wss" : "ws"
        parts.path = "/v1/sync"
        guard let url = parts.url else { return false }
        let socket = transport.session(for: url).webSocketTask(with: URLRequest(url: url, timeoutInterval: 8))
        socket.maximumMessageSize = maxStatusBytes
        let timeout = Task {
            do { try await Task.sleep(for: .seconds(8)) } catch { return }
            socket.cancel(with: .goingAway, reason: nil)
        }
        defer { timeout.cancel(); socket.cancel(with: .normalClosure, reason: nil) }
        socket.resume()
        var auth = ["type": "auth", "token": token, "mode": "invalidate"]
        auth["agentId"] = agentId
        do {
            let bytes = try JSONSerialization.data(withJSONObject: auth)
            try await socket.send(.string(String(decoding: bytes, as: UTF8.self)))
            guard case let .string(text) = try await socket.receive(),
                  let event = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return false }
            return event["type"] as? String == "ready"
        } catch { return false }
    }

    static func save(input: [String: Any], in directory: URL) throws -> (id: String, selected: Bool) {
        var store = try loadStoreStrict(in: directory)
        let result = try edit(input, store: &store)
        try saveStore(store, in: directory)
        return result
    }

    private static func edit(_ input: [String: Any], store: inout GatewayRegistryFile) throws -> (id: String, selected: Bool) {
        let rawName = (input["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let rawUrl = (input["url"] as? String) ?? ""
        let normalizedUrl = try normalizeGatewayURL(rawUrl)
        let name = rawName.isEmpty ? (URL(string: normalizedUrl)?.host ?? normalizedUrl) : String(rawName.prefix(80))
        let providedToken = (input["token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let agentId = try validateAgentId(input["agentId"] as? String)
        let now = iso.string(from: Date())
        let id = (input["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetId: String
        if let id, !id.isEmpty, id != localId, let index = store.items.firstIndex(where: { $0.id == id }) {
            guard store.activeId != id || input["select"] as? Bool == true else { throw BridgeError(code: "conflict") }
            let urlChanged = store.items[index].url != normalizedUrl
            let token: String
            if !providedToken.isEmpty {
                token = providedToken
            } else if !urlChanged {
                token = store.items[index].token
            } else {
                // Never carry an existing secret over to a different Gateway URL.
                throw BridgeError(code: "invalid_token")
            }
            guard token.count >= 16, token.rangeOfCharacter(from: .controlCharacters) == nil else {
                throw BridgeError(code: "invalid_token")
            }
            store.items[index].name = name
            store.items[index].url = normalizedUrl
            store.items[index].token = token
            if urlChanged || store.items[index].agentId == nil { store.items[index].agentId = agentId }
            store.items[index].updatedAt = now
            targetId = id
        } else {
            guard providedToken.count >= 16, providedToken.rangeOfCharacter(from: .controlCharacters) == nil else {
                throw BridgeError(code: "invalid_token")
            }
            let created = SavedGatewayProfile(
                id: UUID().uuidString.lowercased(),
                name: name,
                url: normalizedUrl,
                token: providedToken,
                agentId: agentId,
                createdAt: now,
                updatedAt: now
            )
            store.items.append(created)
            targetId = created.id
        }
        let select = input["select"] as? Bool ?? false
        if select { store.activeId = targetId }
        return (targetId, select)
    }

    static func delete(id: String, in directory: URL) throws {
        guard id != localId else { throw BridgeError(code: "invalid_request") }
        var store = try loadStoreStrict(in: directory)
        guard store.items.contains(where: { $0.id == id }) else {
            throw BridgeError(code: "not_found")
        }
        if store.activeId == id {
            throw BridgeError(code: "cannot_delete_active")
        }
        store.items.removeAll { $0.id == id }
        try saveStore(store, in: directory)
    }

    static func select(id: String, in directory: URL, hasLocalRuntime: Bool) throws {
        var store = try loadStoreStrict(in: directory)
        if id == localId {
            guard hasLocalRuntime else { throw BridgeError(code: "unavailable") }
            store.activeId = nil
        } else {
            guard store.items.contains(where: { $0.id == id }) else {
                throw BridgeError(code: "not_found")
            }
            store.activeId = id
        }
        try saveStore(store, in: directory)
    }

    // Stage edits in memory. A failed or stale probe must never change the active profile.
    static func stageSwitch(_ input: [String: Any], saving: Bool, in directory: URL, hasLocalRuntime: Bool,
                            fileConnection: CollectorConfig? = nil)
        throws -> (target: CollectorConfig?, id: String, commit: () throws -> Void) {
        let previous = try loadStoreStrict(in: directory)
        var next = previous
        let id: String
        if saving {
            id = try edit(input, store: &next).id
        } else {
            guard let selection = input["id"] as? String, !selection.isEmpty else { throw BridgeError(code: "invalid_request") }
            id = selection
        }
        let target: CollectorConfig?
        if id == localId {
            guard hasLocalRuntime else { throw BridgeError(code: "unavailable") }
            target = nil
            next.activeId = nil
        } else if id == "connection" {
            guard let fileConnection else { throw BridgeError(code: "not_found") }
            try CollectorApp.validate(fileConnection)
            target = fileConnection
            next.activeId = nil
        } else {
            guard let profile = next.items.first(where: { $0.id == id }) else { throw BridgeError(code: "not_found") }
            target = try configuration(for: profile, in: directory)
            next.activeId = id
        }
        return (target, id, {
            guard try loadStoreStrict(in: directory) == previous else { throw BridgeError(code: "conflict") }
            try saveStore(next, in: directory)
        })
    }

    static func verify(_ target: CollectorConfig, in directory: URL, transport: LocalTransport) async throws {
        var probe: [String: Any] = ["url": target.url, "token": target.token, "quick": true]
        probe["agentId"] = target.agentId
        let result = try await test(input: probe, in: directory, transport: transport)
        guard result["ok"] as? Bool == true else { throw BridgeError(code: result["error"] as? String ?? "unreachable") }
    }
}
