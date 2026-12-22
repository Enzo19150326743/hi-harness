import SwiftUI

struct CompanionQuota: Decodable, Identifiable {
    let profileId: String
    let kind: String
    let limits: [Limit]
    var id: String { profileId }

    struct Limit: Decodable {
        let name: String?
        let remainingPercent: Double
        let windowMinutes: Int?
        let resetsAt: TimeInterval?

        var title: String {
            let period: String
            switch windowMinutes {
            case 10080: period = DesktopLanguage.text("每周", "Weekly")
            case 1440: period = DesktopLanguage.text("每日", "Daily")
            case 300: period = DesktopLanguage.text("当前时段", "Session")
            case let minutes? where minutes % 60 == 0: period = DesktopLanguage.text("\(minutes / 60) 小时", "\(minutes / 60)h")
            case let minutes?: period = DesktopLanguage.text("\(minutes) 分钟", "\(minutes)m")
            case nil: return name ?? DesktopLanguage.text("当前时段", "Session")
            }
            return name.map { "\($0) · \(period)" } ?? period
        }

        func resetText(at now: Date) -> String? {
            guard let resetsAt else { return nil }
            let seconds = resetsAt - now.timeIntervalSince1970
            guard seconds > 0 else { return DesktopLanguage.text("等待刷新", "Refresh to check") }
            let minutes = Int(ceil(seconds / 60))
            let days = minutes / 1440, hours = minutes / 60 % 24
            let duration = days > 0
                ? DesktopLanguage.text("\(days) 天 \(hours) 小时", "\(days)d \(hours)h")
                : hours > 0 ? DesktopLanguage.text("\(hours) 小时 \(minutes % 60) 分钟", "\(hours)h \(minutes % 60)m")
                : DesktopLanguage.text("\(minutes) 分钟", "\(minutes)m")
            return DesktopLanguage.text("\(duration)后重置", "Resets in \(duration)")
        }
    }

    static func runtimeName(_ kind: String) -> String {
        ["codex": "Codex", "claude-code": "Claude Code", "antigravity": "Antigravity",
         "dsh": "DeepSeek Harness", "gemini": "Gemini", "pi": "Pi", "openclaw": "OpenClaw",
         "opencode": "OpenCode"][kind] ?? kind
    }
}

@MainActor final class CompanionUsage: ObservableObject {
    enum Mode { case closed, preview, pinned }
    @Published private(set) var mode = Mode.closed
    @Published private(set) var profiles: [CompanionQuota]?
    @Published private(set) var updatedAt: Date?
    private let accounts: DesktopAccounts?
    private var refresh: Task<Void, Never>?
    private var pendingClose: Task<Void, Never>?

    init(accounts: DesktopAccounts?) { self.accounts = accounts }

    func hover(_ inside: Bool) {
        pendingClose?.cancel()
        if inside {
            if mode == .closed { open(.preview) }
        } else if mode == .preview {
            // Let the pointer cross the gap between the button and the card.
            pendingClose = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(180))
                if !Task.isCancelled, self?.mode == .preview { self?.dismiss() }
            }
        }
    }

    func toggle() {
        if mode == .pinned { dismiss() }
        else if mode == .preview { mode = .pinned }
        else { open(.pinned) }
    }

    private func open(_ next: Mode) {
        mode = next
        guard let accounts else { profiles = []; return }
        let identity = accounts.identity.revision
        refresh = Task { [weak self] in
            do {
                let (data, _) = try await accounts.requestData("/v1/runtime-profiles/quotas", post: false, body: nil, timeout: 7)
                let quotas = try JSONDecoder().decode([CompanionQuota].self, from: data)
                guard !Task.isCancelled else { return }
                guard identity == accounts.identity.revision else { self?.dismiss(); return }
                self?.profiles = quotas
                self?.updatedAt = Date()
            } catch {
                if !Task.isCancelled { self?.profiles = [] }
            }
        }
    }

    func dismiss() {
        refresh?.cancel()
        refresh = nil
        pendingClose?.cancel()
        pendingClose = nil
        mode = .closed
        profiles = nil
        updatedAt = nil
    }
}

struct CompanionUsageButton: View {
    @ObservedObject var usage: CompanionUsage
    var body: some View {
        Button(action: usage.toggle) {
            Image(systemName: "chart.bar.fill")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(usage.mode == .closed ? Color.secondary : .blue)
                .frame(width: 32, height: 32)
                .background(Color.blue.opacity(usage.mode == .closed ? 0 : 0.1), in: RoundedRectangle(cornerRadius: 8))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover(perform: usage.hover)
        .accessibilityLabel(DesktopLanguage.text("查看剩余额度", "Usage"))
        .accessibilityAddTraits(usage.mode == .pinned ? .isSelected : [])
    }
}

struct CompanionUsageOverlay: View {
    @ObservedObject var usage: CompanionUsage
    @State private var filter: String?
    private var unavailable: String { DesktopLanguage.text("暂不可用", "Unavailable") }

    var body: some View {
        if usage.mode != .closed {
            ZStack(alignment: .topTrailing) {
                VStack(spacing: 0) {
                    // Leave the Usage and close buttons accessible in the header.
                    Color.clear.contentShape(Rectangle()).onTapGesture { usage.dismiss() }
                        .frame(height: 55).padding(.trailing, 100)
                    Color.clear.contentShape(Rectangle()).onTapGesture { usage.dismiss() }
                }
                TimelineView(.periodic(from: Date(), by: 60)) { context in
                    card(usage.profiles ?? [], at: context.date)
                }
                .padding(.top, 7).contentShape(Rectangle()).onHover(perform: usage.hover)
                .padding(.trailing, 13).padding(.top, 55)
            }
            .onDisappear { filter = nil }
        }
    }

    private func card(_ profiles: [CompanionQuota], at now: Date) -> some View {
        let kinds = Set(profiles.map(\.kind)).sorted()
        let all = DesktopLanguage.text("全部运行时", "All runtimes")
        return VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text(DesktopLanguage.text("订阅剩余额度", "Subscription remaining"))
                    .font(.system(size: 12, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.85)
                Spacer(minLength: 4)
                if !kinds.isEmpty {
                    Menu {
                        Button(all) { filter = nil }
                        ForEach(kinds, id: \.self) { kind in
                            Button(CompanionQuota.runtimeName(kind)) { filter = kind }
                        }
                    } label: { Text(filter.map(CompanionQuota.runtimeName) ?? all).lineLimit(1) }
                    .menuStyle(.borderlessButton).controlSize(.small).fixedSize()
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .background(Color.secondary.opacity(0.07), in: RoundedRectangle(cornerRadius: 6))
                    .accessibilityLabel(DesktopLanguage.text("按运行时筛选", "Filter by runtime"))
                }
            }
            if usage.profiles == nil {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            } else if profiles.isEmpty {
                Text(unavailable).foregroundStyle(.secondary)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 7) {
                        ForEach(profiles.filter { filter == nil || $0.kind == filter }) { profile in
                            Divider()
                            HStack {
                                Text(CompanionQuota.runtimeName(profile.kind)).font(.system(size: 13, weight: .semibold))
                                if profiles.filter({ $0.kind == profile.kind }).count > 1 {
                                    Text(profile.profileId).lineLimit(1).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if profile.limits.isEmpty { Text(unavailable).foregroundStyle(.secondary) }
                            }
                            ForEach(profile.limits.indices, id: \.self) { index in
                                row(profile.limits[index], at: now)
                            }
                        }
                    }
                }
                .frame(maxHeight: 202)
                .scrollBounceBehavior(.basedOnSize)
            }
            if let time = usage.updatedAt {
                Divider()
                HStack(spacing: 5) {
                    Image(systemName: "clock")
                    Text(DesktopLanguage.text("更新于", "Updated"))
                    Text(time, style: .time)
                }.font(.system(size: 10)).foregroundStyle(.secondary)
            }
        }
        .font(.system(size: 11)).padding(13).frame(width: 292)
        .background(alignment: .topTrailing) {
            ZStack(alignment: .topTrailing) {
                RoundedRectangle(cornerRadius: 2).fill(.white)
                    .frame(width: 13, height: 13).rotationEffect(.degrees(45)).offset(x: -65, y: -5)
                RoundedRectangle(cornerRadius: 15).fill(.white)
            }
            .compositingGroup().shadow(color: .black.opacity(0.18), radius: 8, y: 3)
        }
    }

    private func row(_ limit: CompanionQuota.Limit, at now: Date) -> some View {
        let low = limit.remainingPercent <= 20
        let percent = Int(limit.remainingPercent.rounded())
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(limit.title).lineLimit(1)
                Spacer()
                Text(DesktopLanguage.text("剩余 \(percent)%", "\(percent)% left"))
                    .bold().monospacedDigit().foregroundStyle(low ? Color(red: 0.68, green: 0.31, blue: 0.02) : .primary)
            }
            GeometryReader { size in
                Capsule().fill(Color.secondary.opacity(0.17))
                    .overlay(alignment: .leading) {
                        Capsule().fill(low ? Color.orange : .blue)
                            .frame(width: size.size.width * limit.remainingPercent / 100)
                    }
            }.frame(height: 5).accessibilityHidden(true)
            if let reset = limit.resetText(at: now) {
                Text(reset).font(.system(size: 10)).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
