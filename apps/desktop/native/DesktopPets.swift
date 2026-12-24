import AppKit
import CryptoKit

private struct PetPreference: Codable { let desiredPetId: String }

@MainActor final class DesktopPets: ObservableObject {
    @Published private(set) var resource: PetResource?
    @Published private(set) var notice = ""
    var onChanged: (() -> Void)?
    private let bundled: PetResource?
    private let accounts: DesktopAccounts?
    private let directory: URL?
    private let startupAnimationFile: URL?
    private var catalog: PetCatalog?
    private var desiredPetId: String?
    private var revision = UUID().uuidString
    private var identity: String?
    private var generation = 0
    private var polling: Task<Void, Never>?
    private var catalogRefresh: (generation: Int, task: Task<Void, Never>)?
    private var decoded: [String: PetResource] = [:]

    init(accounts: DesktopAccounts? = nil, config: CollectorConfig? = nil, bundle: URL? = Bundle.main.resourceURL?.appendingPathComponent("companion/default-pet")) {
        self.accounts = accounts
        if let config {
            let service = SHA256.hash(data: Data(config.url.utf8)).map { String(format: "%02x", $0) }.joined()
            let collector = URL(fileURLWithPath: config.statusPath).deletingLastPathComponent()
            directory = collector.appendingPathComponent("pets/" + service)
            startupAnimationFile = StartupPetAnimation.cacheURL(collector: collector)
        } else { directory = nil; startupAnimationFile = nil }
        do {
            guard let bundle else { throw PetError.unavailable }
            bundled = try PetResource.bundled(at: bundle)
        } catch { bundled = nil; notice = DesktopLanguage.text("默认宠物无法加载，请重新安装客户端。", "Could not load the default pet. Reinstall hi harness.") }
        resource = bundled
        if let directory, FileManager.default.fileExists(atPath: directory.appendingPathComponent("selection.json").path) {
            do { desiredPetId = try JSONDecoder().decode(PetPreference.self, from: Data(contentsOf: directory.appendingPathComponent("selection.json"))).desiredPetId }
            catch { notice = DesktopLanguage.text("无法读取宠物偏好；正在使用默认宠物。", "Could not read your pet preference. The default pet is active.") }
        }
    }
    func start(onReady: @escaping () -> Void) {
        polling?.cancel()
        polling = Task { [weak self] in
            await self?.refresh()
            guard !Task.isCancelled else { return }
            onReady()
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { return }
                await self?.refresh()
            }
        }
    }
    func close() { generation += 1; polling?.cancel(); polling = nil; catalogRefresh?.task.cancel(); catalogRefresh = nil }
    func identityChanged() {
        generation += 1; identity = nil; catalog = nil; decoded = [:]
        resource = bundled; revision = UUID().uuidString
        notice = DesktopLanguage.text("正在确认当前身份可用的宠物…", "Checking which pets are available for this account…")
        onChanged?()
        Task { [weak self] in await self?.refresh() }
    }
    private func currentIdentity() throws -> String {
        guard let accounts, try accounts.identity.current() != nil else { throw PetError.identityChanged }
        let current = accounts.identity.revision
        if identity != current {
            generation += 1; identity = current; catalog = nil; decoded = [:]
            resource = bundled; revision = UUID().uuidString
        }
        return current
    }
    private func fetchCatalog() async throws -> PetCatalog {
        guard let accounts else { throw PetError.unavailable }
        let value = try await accounts.request("/v1/pets?petApiVersion=1")
        let catalog = try JSONDecoder().decode(PetCatalog.self, from: JSONSerialization.data(withJSONObject: value))
        try catalog.validate()
        return catalog
    }
    private func load(_ item: PetCatalogItem, identity: String) async throws -> PetResource {
        if let loaded = decoded[item.key] { return loaded }
        if let bundled, bundled.item.key == item.key { return bundled }
        guard let accounts else { throw PetError.unavailable }
        var assets: [String: Data] = [:]
        for file in item.files {
            let (data, mime) = try await accounts.pluginAsset(item.assetPath(for: file.path), expectedIdentity: identity, maxBytes: PetFileLimits.assetBytes)
            guard let format = PetImageFormat(path: file.path),
                  mime.split(separator: ";").first.map(String.init) == format.mime else { throw PetError.invalidAsset }
            assets[file.path] = data
        }
        // Decode and verify before touching the selection or persisted preference.
        return try PetResource(item: item, assets: assets)
    }
    func refresh() async {
        guard accounts != nil else { return }
        _ = try? currentIdentity()
        if let catalogRefresh, catalogRefresh.generation == generation {
            await catalogRefresh.task.value
            return
        }
        let operation = generation
        let task = Task<Void, Never> { [weak self] in
            await self?.refreshCatalog()
        }
        catalogRefresh = (operation, task)
        await task.value
        if catalogRefresh?.generation == operation { catalogRefresh = nil }
    }
    private func refreshCatalog() async {
        guard !Task.isCancelled else { return }
        let previous = revision
        defer { if previous != revision { onChanged?() } }
        var operation = generation
        var refreshingIdentity = accounts?.identity.revision
        do {
            let current = try currentIdentity(), selection = revision
            operation = generation; refreshingIdentity = current
            let latest = try await fetchCatalog()
            guard current == accounts?.identity.revision, operation == generation, selection == revision else { return }
            let requested = desiredPetId ?? latest.defaultPetId
            let available = latest.items.first { $0.id == requested && $0.status == "available" }
            guard let item = available ?? latest.items.first(where: { $0.id == latest.defaultPetId && $0.status == "available" }) else { throw PetError.unavailable }
            let loaded = try await load(item, identity: current)
            guard current == accounts?.identity.revision, operation == generation, selection == revision else { return }
            // An upgrade can fall back to the already loaded bundle on the first successful catalog.
            let changed = resource?.item.key != loaded.item.key
            if catalog == nil || changed { cacheStartupAnimation(loaded) }
            catalog = latest
            if changed { resource = loaded; revision = UUID().uuidString }
            decoded = [loaded.item.key: loaded]
            notice = available == nil ? DesktopLanguage.text("所选宠物已不可用，暂时使用默认宠物；原偏好已保留。", "Your selected pet is unavailable. The default pet is active and your preference is saved.") : ""
        } catch {
            guard operation == generation, refreshingIdentity == accounts?.identity.revision else { return }
            if (try? accounts?.identity.current()) == nil || (error as? BridgeError)?.code == "unauthenticated" {
                if resource?.item.key != bundled?.item.key || catalog != nil { revision = UUID().uuidString }
                resource = bundled; catalog = nil; notice = DesktopLanguage.text("登录后可选择宠物。", "Sign in to choose a pet.")
            } else { notice = DesktopLanguage.text("暂时无法确认宠物目录，保留当前外观。请稍后重试。", "Could not verify the pet catalog. Your current appearance is active. Try again later.") }
        }
    }
    private func cacheStartupAnimation(_ resource: PetResource) {
        guard let file = startupAnimationFile else { return }
        do {
            if resource.item.key == bundled?.item.key {
                if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
            } else {
                let animation = try StartupPetAnimation(resource: resource)
                try JSONEncoder().encode(animation).write(to: file, options: .atomic)
            }
        } catch {
            // A failed cache write falls back to the bundled Pet next launch.
            try? FileManager.default.removeItem(at: file)
            NSLog("hi harness startup Pet cache could not be saved: %@", error.localizedDescription)
        }
    }

    func loadedAtlas(path: String, expectedIdentity: String) -> Data? {
        guard expectedIdentity == accounts?.identity.revision, identity == expectedIdentity,
              let resource, let file = resource.item.files.first(where: { resource.item.assetPath(for: $0.path) == path }) else { return nil }
        return resource.atlasData[file.path]
    }
    func state(refreshCatalog: Bool = true) async throws -> [String: Any] {
        let current = accounts?.identity.revision
        if refreshCatalog || catalog == nil { await refresh() }
        guard current == accounts?.identity.revision else { throw PetError.identityChanged }
        var result: [String: Any] = ["selectionRevision": revision, "notice": notice,
            "desiredPetId": desiredPetId as Any? ?? NSNull(), "currentPetId": resource?.item.id as Any? ?? NSNull(),
            "currentContentDigest": resource?.item.contentDigest as Any? ?? NSNull()]
        if let catalog { result["catalog"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(catalog)) }
        return result
    }
    func select(_ input: [String: Any]) async throws -> [String: Any] {
        let previous = revision
        defer { if previous != revision { onChanged?() } }
        let current = try currentIdentity()
        guard input["identity"] as? String == current else { throw PetError.identityChanged }
        guard let id = input["id"] as? String, let version = input["version"] as? String,
              let digest = input["contentDigest"] as? String, let expected = input["expectedSelectionRevision"] as? String,
              Set(input.keys) == Set(["method", "identity", "id", "version", "contentDigest", "expectedSelectionRevision"]),
              expected == revision else { throw PetError.conflict }
        generation += 1
        let operation = generation
        let latest = try await fetchCatalog()
        guard let item = latest.items.first(where: { $0.id == id && $0.version == version && $0.contentDigest == digest && $0.status == "available" }) else { throw PetError.unavailable }
        let loaded = try await load(item, identity: current)
        guard operation == generation, expected == revision else { throw PetError.conflict }
        guard current == accounts?.identity.revision else { throw PetError.identityChanged }
        guard let directory else { throw PetError.unavailable }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(PetPreference(desiredPetId: id)).write(to: directory.appendingPathComponent("selection.json"), options: .atomic)
        desiredPetId = id; catalog = latest; resource = loaded; decoded = [loaded.item.key: loaded]
        cacheStartupAnimation(loaded)
        revision = UUID().uuidString; notice = ""
        // No await after commit: a lost reply is recovered with petState, never by retrying select.
        return ["currentPetId": id, "currentContentDigest": digest, "selectionRevision": revision]
    }
}
