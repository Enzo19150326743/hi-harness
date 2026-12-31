import Foundation
import CryptoKit
import Darwin

// Portable connection descriptors contain service identity and optional device pairing.
struct RuntimeConnection: Decodable {
    let url: String
    let token: String
    var agentId: String?
    var connectionId: String?
    var deviceId: String?

    func directories(in directory: URL) -> (endpoint: URL, local: URL) {
        let key = SHA256.hash(data: Data([url, agentId ?? "default", connectionId ?? "", deviceId ?? ""].joined(separator: "\n").utf8)).map { String(format: "%02x", $0) }.joined()
        let endpoint = directory.appendingPathComponent(key, isDirectory: true)
        let credentialKey = SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
        let local = endpoint.appendingPathComponent(credentialKey, isDirectory: true)
        return (endpoint, local)
    }
}

struct DesktopCredential {
    let token: String
    let agentId: String
    let local: Bool
}
private struct SavedDesktopIdentity: Codable {
    let token: String?
    let agentId: String
    let local: Bool
}

// Per-service desktop login. Tokens never enter WebView storage or collector configuration.
@MainActor final class DesktopIdentity {
    private let config: CollectorConfig
    private let requiresLogin: Bool
    private var loaded = false
    private var selected: DesktopCredential?
    private(set) var revision = UUID().uuidString
    init(config: CollectorConfig, requiresLogin: Bool = false) { self.config = config; self.requiresLogin = requiresLogin }
    private var directory: URL {
        URL(fileURLWithPath: config.queuePath).deletingLastPathComponent().appendingPathComponent("auth")
    }
    private var file: URL {
        let key = (Bundle.main.bundleIdentifier ?? "dev.hh.desktop") + "\n" + config.url
        let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent("account-session-" + hash + ".json")
    }
    /// 以当前服务的登录文件位置区分实例，不向页面提供本机路径或凭据。
    var serviceId: String {
        SHA256.hash(data: Data(file.standardizedFileURL.path.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    var local: DesktopCredential { DesktopCredential(token: config.token, agentId: config.agentId ?? "default", local: true) }
    func current() throws -> DesktopCredential? {
        if loaded { return selected }
        let data: Data
        do { data = try Data(contentsOf: file) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            selected = requiresLogin ? nil : local; loaded = true
            return selected
        }
        let saved = try JSONDecoder().decode(SavedDesktopIdentity.self, from: data)
        if saved.local { selected = DesktopCredential(token: config.token, agentId: saved.agentId, local: true) }
        else if let token = saved.token { selected = DesktopCredential(token: token, agentId: saved.agentId, local: false) }
        else { selected = nil }
        loaded = true
        return selected
    }
    // A late 401 must not clear a replacement login or the Gateway's own token.
    func invalidateExpired(_ expired: DesktopCredential) throws {
        guard !expired.local, selected?.token == expired.token else { return }
        loaded = false
        if let persisted = try current(), !persisted.local, persisted.token == expired.token {
            try save(nil)
        }
    }
    func save(_ credential: DesktopCredential?) throws {
        let saved = SavedDesktopIdentity(token: credential?.local == false ? credential?.token : nil, agentId: credential?.agentId ?? "default", local: credential?.local ?? false)
        let data = try JSONEncoder().encode(saved)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        let temporary = directory.appendingPathComponent(".account-session-" + UUID().uuidString)
        let descriptor = Darwin.open(temporary.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        defer { _ = Darwin.unlink(temporary.path) }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        try handle.write(contentsOf: data)
        try handle.synchronize()
        try handle.close()
        guard Darwin.rename(temporary.path, file.path) == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        selected = credential; loaded = true; revision = UUID().uuidString
    }
}
