import Foundation

struct BridgeError: Error { let code: String }
struct CollectorConfig {
    let url: String
    let token: String
    let agentId: String?
    let queuePath: String
}
enum CollectorApp { static func validate(_ config: CollectorConfig) throws {} }
enum DesktopLanguage { static func text(_ zh: String, _ en: String) -> String { en } }
extension RuntimeConnection {
    func configuration(in directory: URL) throws -> CollectorConfig {
        CollectorConfig(url: url, token: token, agentId: agentId, queuePath: directories(in: directory).local.path)
    }
}

@main struct GatewayRegistryCheck {
    @MainActor static func main() async throws {
        let flows = GatewayLogins()
        _ = try await flows.start(path: "agy") { ["phase": "waiting", "flowId": "a"] }
        var cancelled: [String: String] = [:]
        // A failed switch retires only the candidate.
        await GatewayLogins().retire { cancelled[$0] = $1 }
        precondition(cancelled.isEmpty)
        var pending: CheckedContinuation<Void, Never>?
        let login = Task { @MainActor in
            _ = try await flows.start(path: "codex?profileId=B") {
                await withCheckedContinuation { pending = $0 }
                return ["phase": "waiting", "flowId": "b"]
            }
        }
        while pending == nil { await Task.yield() }
        Task { @MainActor in pending?.resume() }
        await flows.retire { cancelled[$0] = $1 }
        try await login.value
        precondition(cancelled == ["agy": "a", "codex": "b"])
        await flows.retire { _, _ in preconditionFailure("duplicate cancellation") }

        let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let transport = LocalTransport()
        defer { transport.invalidateAndCancel() }
        let result = try await DesktopGateways.test(input: [
            "url": CommandLine.arguments[2], "token": UUID().uuidString
        ], in: directory, transport: transport)
        precondition(result["error"] as? String == "invalid_protocol")
        let example = try normalizeGatewayURL("http://192.168.1.10:8080")
        precondition(example == "http://192.168.1.10:8080" && isAllowedPlaintextGatewayHost("192.168.1.10"))
        let endpoint = "http://127.0.0.2:8080"
        let first = try DesktopGateways.save(input: [
            "url": endpoint, "token": UUID().uuidString, "agentId": "agent-a"
        ], in: directory)
        let second = try DesktopGateways.save(input: [
            "url": endpoint, "token": UUID().uuidString, "agentId": "agent-b"
        ], in: directory)
        do {
            _ = try DesktopGateways.save(input: ["id": first.id, "url": "https://other.example"], in: directory)
            fatalError("A new destination requires its own credential")
        } catch let error as BridgeError where error.code == "invalid_token" {}
        _ = try DesktopGateways.save(input: ["id": first.id, "name": "Edited", "url": endpoint, "select": true], in: directory)
        guard let a = DesktopGateways.activeRemoteConfig(in: directory) else { fatalError() }
        precondition(a.config.agentId == "agent-a")
        let staged = try DesktopGateways.stageSwitch(["id": second.id], saving: false, in: directory, hasLocalRuntime: true)
        precondition(staged.target?.agentId == "agent-b")
        precondition(DesktopGateways.activeRemoteConfig(in: directory)?.profile.id == first.id)
        _ = try DesktopGateways.save(input: ["id": second.id, "name": "Changed", "url": endpoint], in: directory)
        do {
            try staged.commit()
            fatalError("A stale switch must not overwrite updated profiles")
        } catch let error as BridgeError where error.code == "conflict" {}
        precondition(DesktopGateways.activeRemoteConfig(in: directory)?.profile.id == first.id)
        let undo = try DesktopGateways.rollback(in: directory)
        try DesktopGateways.select(id: second.id, in: directory, hasLocalRuntime: true)
        guard let b = DesktopGateways.activeRemoteConfig(in: directory) else { fatalError() }
        precondition(a.config.queuePath != b.config.queuePath)
        let source = DesktopIdentity(config: a.config)
        let candidate = DesktopIdentity(config: b.config)
        let expired = DesktopCredential(token: UUID().uuidString, agentId: "agent-b", local: false)
        try source.save(source.local)
        try candidate.save(expired)
        try candidate.invalidateExpired(expired)
        let retry = try DesktopIdentity(config: b.config).current()
        let original = try DesktopIdentity(config: a.config).current()
        precondition(retry == nil && original?.token == a.config.token)
        try candidate.save(expired)
        let replacement = DesktopCredential(token: UUID().uuidString, agentId: "agent-b", local: false)
        try DesktopIdentity(config: b.config).save(replacement)
        try candidate.invalidateExpired(expired)
        let retained = try DesktopIdentity(config: b.config).current()
        precondition(retained?.token == replacement.token)
        let list = try DesktopGateways.list(in: directory, currentConfig: a.config, hasLocalRuntime: true, connectionOverride: false)
        precondition(list["activeId"] as? String != second.id)
        let file = CollectorConfig(url: "https://file.example", token: UUID().uuidString, agentId: nil, queuePath: directory.path)
        let saved = try DesktopGateways.list(in: directory, currentConfig: b.config, hasLocalRuntime: false,
                                             connectionOverride: false, fileConnection: file)
        let entries = saved["items"] as! [[String: Any]]
        precondition(entries.first?["id"] as? String == "connection" && entries.first?["token"] == nil)
        let back = try DesktopGateways.stageSwitch(["id": "connection"], saving: false, in: directory,
                                                    hasLocalRuntime: false, fileConnection: file)
        precondition(back.target?.token == file.token)
        precondition(DesktopGateways.activeRemoteConfig(in: directory)?.profile.id == second.id)
        try back.commit()
        precondition(DesktopGateways.activeRemoteConfig(in: directory) == nil)
        let registry = try String(contentsOf: directory.appendingPathComponent("gateways.json"), encoding: .utf8)
        precondition(!registry.contains(file.token))
        try undo()
        precondition(DesktopGateways.activeRemoteConfig(in: directory)?.profile.id == first.id)
        try DesktopGateways.delete(id: second.id, in: directory)
        try DesktopGateways.select(id: "local", in: directory, hasLocalRuntime: true)
        precondition(DesktopGateways.activeRemoteConfig(in: directory) == nil)
        for url in ["http://8.8.8.8", "http://0177.0.0.1", "https://host:0", "https://host:65536"] {
            precondition((try? normalizeGatewayURL(url)) == nil)
        }
    }
}
