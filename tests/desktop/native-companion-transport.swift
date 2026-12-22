import AppKit
import Foundation

// The harness supplies only the loopback request constructor and desktop config;
// identity storage, HTTP account transport, WS, refresh and ledger are production sources.
struct CollectorConfig {
    let url: String
    let token = "companion-fixture-token"
    var statusPath: String { queuePath + ".status" }
    let queuePath: String
    let agentId: String? = "first"
}
struct BridgeError: Error { let code: String }
enum CollectorApp {
    static func request(_ config: CollectorConfig, _ path: String) -> URLRequest {
        URLRequest(url: URL(string: config.url + path)!)
    }
}

@main struct CompanionTransportTest {
    @MainActor static func main() {
        UserDefaults.standard.set(CommandLine.arguments.contains("en") ? "en" : "zh-CN", forKey: "hh.desktop.language")
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            let config = CollectorConfig(url: CommandLine.arguments[1], queuePath: CommandLine.arguments[2] + "/queue.sqlite")
            let accounts = DesktopAccounts(config: config, requiresLogin: false)
            let model = DesktopCompanion(accounts: accounts, config: config)
            var foreground = true
            var seen: Set<String> = []
            var opened: String?
            var unreadChanges: [CompanionUnread] = []
            model.onOpen = { opened = $0?.key }
            model.onUnreadChanged = { unreadChanges.append(model.unread) }
            model.isForeground = { foreground }
            model.isViewing = { seen.contains($0.key) }
            var visibilityChanges: [Bool] = []
            model.onPetVisibilityChanged = { visibilityChanges.append($0) }
            model.show()
            precondition(model.petVisible && app.windows.contains { $0.title == DesktopLanguage.text("hi harness 桌宠", "hi harness pet") && $0.isVisible })
            precondition(model.petVisibilityMenuTitle == DesktopLanguage.text("隐藏宠物", "Hide pet"))
            let pet = app.windows.first { $0.title == DesktopLanguage.text("hi harness 桌宠", "hi harness pet") }!
            let expandedFrame = pet.frame
            model.setPetCompacted(true)
            precondition(model.petVisible && !pet.isVisible)
            model.setPetCompacted(false)
            precondition(pet.isVisible && pet.frame == expandedFrame)
            model.setPetVisible(false)
            precondition(!model.petVisible && !app.windows.contains { $0.title == DesktopLanguage.text("hi harness 桌宠", "hi harness pet") && $0.isVisible })
            model.togglePanel()
            precondition(!model.petVisible && app.keyWindow?.title == DesktopLanguage.text("hi harness 桌宠消息", "hi harness pet messages"))
            precondition(model.petVisibilityMenuTitle == DesktopLanguage.text("展示宠物", "Show pet"))
            model.togglePetVisibility()
            precondition(model.petVisible && app.windows.contains { $0.title == DesktopLanguage.text("hi harness 桌宠", "hi harness pet") && $0.isVisible })
            precondition(visibilityChanges == [true, false, true])
            model.dismissPanel()
            do {
                try await until { model.pendingCount == 1 && model.resultCount == 2 }
                let approval = model.items.first(where: { $0.key == "approval" })!
                let english = DesktopLanguage.languageTag == "en"
                precondition(approval.displayTitle == (english ? "Approval required" : "需要你确认"))
                precondition(approval.displaySource == (english ? "Side chat: 团队 <Ops>" : "旁聊：团队 <Ops>"))
                precondition(model.items.first(where: { $0.kind == "result" })?.displaySummary == "外部原文 / R&D")
                precondition(model.connection == "connected" && model.unreadCount == 3)
                precondition(unreadChanges.last == CompanionUnread(main: true, goalIds: []))
                precondition(model.activeWork.first?.title == "整理周报" && model.activeWork.first?.goalId == "weekly")
                precondition(model.items.contains { $0.key == "fresh" })
                precondition(model.items.contains { $0.key == "history" })
                precondition(model.speech == nil)
                model.openNotice("approval")
                precondition(opened == "approval" && model.pendingCount == 1)
                seen = ["approval"]; model.viewingDidChange()
                precondition(model.pendingCount == 1 && model.unreadCount == 2)
                // Reading before the five-second batch is due cancels its banner.
                model.markResultsRead()
                precondition(model.pendingCount == 1 && model.resultCount == 0 && model.unreadCount == 0)
                precondition(unreadChanges.last == CompanionUnread(main: false, goalIds: []))
                try await Task.sleep(nanoseconds: 5_500_000_000)
                precondition(model.speech == nil)
                foreground = false
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.speech?.items.count == 2 }
                precondition(model.speech!.items.allSatisfy { $0.kind == "result" })
                model.openSpeech()
                precondition(model.speech == nil && model.resultCount == 2 && model.unreadCount == 2)
                precondition(opened == "approval")
                precondition(app.keyWindow?.title == DesktopLanguage.text("hi harness 桌宠消息", "hi harness pet messages"))
                model.openNotice("result-a")
                precondition(opened == "result-a" && model.resultCount == 2)
                seen.insert("result-a"); model.viewingDidChange()
                precondition(model.resultCount == 1 && model.items.contains { $0.key == "result-b" })
                model.markResultsRead()
                model.openNotice("no-longer-present")
                precondition(model.noticeExpired && opened == "result-a")
                model.togglePanel()
                model.mute()
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.pendingCount == 2 && model.resultCount == 1 }
                try await Task.sleep(nanoseconds: 5_500_000_000)
                precondition(model.speech == nil)
                model.resetIdentity()
                try await until { model.pendingCount == 2 && model.resultCount == 1 }
                precondition(model.speech == nil)
                seen = []
                // A newly selected PA never inherits the old PA's live items or responses.
                let revision = accounts.identity.revision
                _ = try await accounts.perform(["action": "selectAgent", "identity": revision, "input": ["agentId": "second"]])
                model.hideForIdentityChange()
                model.resetIdentity()
                precondition(model.items.isEmpty && model.unreadCount == 0 && model.activeWork.isEmpty)
                precondition(unreadChanges.last == CompanionUnread(main: false, goalIds: []))
                try await until { !pet.isVisible && pet.alphaValue == 0 }
                // The new chat can dock the pet synchronously as it is revealed.
                model.onPetVisibilityChanged = { [weak model] visible in model?.setPetCompacted(visible) }
                model.revealPet()
                model.onPetVisibilityChanged = nil
                precondition(model.petVisible && !pet.isVisible)
                model.setPetCompacted(false)
                precondition(pet.isVisible && pet.alphaValue == 1 && pet.frame == expandedFrame)
                try await until { model.pendingCount == 1 && model.items.first?.key == "second-approval" }
                precondition(model.items.allSatisfy { $0.conversationId == "second-chat" })
                precondition(model.activeWork.isEmpty && model.runningCount == 0)
                precondition(unreadChanges.last == CompanionUnread(main: true, goalIds: []))
                // Background speech works with system notifications off and never steals focus.
                precondition(model.speech == nil)
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.speech?.items.first?.key == "second-fresh-approval" }
                precondition(model.pendingCount == 2 && model.unreadCount == 2)
                precondition(!model.notificationsEnabled)
                precondition(app.keyWindow?.title != DesktopLanguage.text("hi harness 桌宠提醒", "hi harness pet reminder"))
                // Only actual destination visibility reads the item; an unresolved
                // approval remains pending after its speech has been removed.
                seen.insert("second-fresh-approval"); model.viewingDidChange()
                precondition(model.speech == nil && model.pendingCount == 2 && model.unreadCount == 1)
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.speech?.items.first?.key == "second-next-approval" }
                model.openSpeech()
                precondition(opened == "second-next-approval" && model.speech == nil)
                precondition(model.pendingCount == 3 && model.unreadCount == 2)
                seen.insert("second-next-approval"); model.viewingDidChange()
                precondition(model.pendingCount == 3 && model.unreadCount == 1)
                // Short completed replies also speak, then disappear when hi harness enters foreground.
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.speech?.items.first?.key == "second-quick-result" }
                precondition(model.speech!.items[0].systemNotification == false)
                foreground = true; model.viewingDidChange()
                precondition(model.speech == nil && model.resultCount == 1)
                foreground = false
                model.setResultNotifications(false)
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.resultCount == 2 }
                try await Task.sleep(nanoseconds: 5_500_000_000)
                precondition(model.speech == nil)
                model.resetIdentity()
                precondition(model.speech == nil)
                try await until { model.pendingCount == 3 }
                precondition(model.speech == nil)
                // Opening a foreground conversation reads all of its items, including
                // off-screen history and Goal reports, without reading other conversations.
                var openedConversation: String? = "second-chat"
                model.isViewing = { foreground && openedConversation == $0.conversationId }
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.resultCount == 7 }
                model.viewingDidChange()
                precondition(model.unread == CompanionUnread(main: true, goalIds: ["goal-a", "goal-b"]))
                foreground = true; model.viewingDidChange()
                precondition(model.unread == CompanionUnread(main: false, goalIds: ["goal-a", "goal-b"]))
                precondition(model.pendingCount == 3 && model.resultCount == 4)
                openedConversation = "goal-a-chat"; model.viewingDidChange()
                precondition(model.unread == CompanionUnread(main: false, goalIds: ["goal-b"]))
                precondition(model.resultCount == 2 && model.pendingCount == 3)
                openedConversation = "goal-b-chat"; model.viewingDidChange()
                precondition(model.unread == CompanionUnread(main: false, goalIds: []))
                precondition(model.unreadCount == 1 && model.pendingCount == 3)
                let updates = unreadChanges.count
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { unreadChanges.count > updates }
                precondition(model.unreadCount == 1 && model.resultCount == 1)
                precondition(model.items.contains { $0.key == "side-chat-result" })
                openedConversation = "side-chat"; model.viewingDidChange()
                precondition(model.unreadCount == 0 && model.resultCount == 0)
                // Reopening the same identity restores these reads; pending work stays pending.
                foreground = false; openedConversation = nil; model.resetIdentity()
                try await until { model.pendingCount == 3 }
                precondition(model.unreadCount == 0 && model.resultCount == 0)
                // Dismissing an error changes only the local ledger, including after reload.
                _ = try await accounts.request("/fixture/advance", post: true)
                try await until { model.pendingCount == 5 }
                for key in ["dismiss-failed", "dismiss-unknown"] {
                    let error = model.items.first { $0.key == key }!
                    precondition(error.canDismiss)
                    model.dismissReminder(error)
                }
                precondition(model.pendingCount == 3 && model.unreadCount == 0 && model.speech == nil)
                model.resetIdentity()
                try await until { model.connection == "connected" && model.pendingCount == 3 }
                precondition(!model.items.contains { $0.canDismiss })
                // The same keys in another PA are still visible; switching back restores dismissal.
                _ = try await accounts.perform(["action": "selectAgent", "identity": accounts.identity.revision, "input": ["agentId": "first"]])
                model.resetIdentity()
                try await until { model.items.filter(\.canDismiss).count == 2 }
                _ = try await accounts.perform(["action": "selectAgent", "identity": accounts.identity.revision, "input": ["agentId": "second"]])
                model.resetIdentity()
                try await until { model.connection == "connected" && model.pendingCount == 3 }
                precondition(model.unreadCount == 0 && !model.items.contains { $0.canDismiss })
                let request = model.items.first { $0.key == "second-approval" }!
                let reviewOnly: [String: Any] = ["id": "a2", "source": "native", "scope": "run", "continuation": "same-run", "kind": "command", "details": ["command": "pwd", "grantRoot": "/"]]
                precondition(request.confirmationContext(reviewOnly) == nil)
                precondition(model.confirmationContexts.isEmpty)
                model.togglePanel()
                try await until { model.confirmationContexts[request.key] != nil }
                precondition(model.confirmationContexts[request.key] == (english ? "Run command: pwd\nDirectory: /tmp" : "执行命令：pwd\n目录：/tmp"))
                let previous = opened
                model.confirmOnce(request)
                model.confirmOnce(request)
                try await until { model.pendingCount == 2 && model.confirming == nil }
                precondition(!model.items.contains(request) && opened == previous)
                let usage = model.usage
                precondition(usage.mode == .closed && usage.profiles == nil)
                usage.hover(true)
                try await until { usage.updatedAt != nil }
                precondition(usage.mode == .preview && usage.profiles?.last?.limits.isEmpty == true)
                let weekly = usage.profiles!.first!.limits[1]
                precondition(weekly.remainingPercent == 12 && weekly.title == (english ? "Weekly" : "每周"))
                precondition(weekly.resetText(at: Date(timeIntervalSince1970: 1893451200)) == (english ? "Resets in 1h 20m" : "1 小时 20 分钟后重置"))
                usage.hover(false)
                usage.hover(true)
                usage.toggle()
                usage.hover(false)
                try await Task.sleep(for: .milliseconds(240))
                precondition(usage.mode == .pinned)
                model.dismissUsageOrPanel()
                precondition(usage.mode == .closed && usage.profiles == nil)
                precondition(app.windows.contains { $0.title == DesktopLanguage.text("hi harness 桌宠消息", "hi harness pet messages") && $0.isVisible })
                usage.toggle()
                try await until { usage.updatedAt != nil }
                model.dismissPanel()
                model.togglePanel()
                precondition(usage.mode == .closed && usage.profiles == nil)
                model.close()
                print("native companion transport passed (\(DesktopLanguage.languageTag))")
                exit(0)
            } catch {
                model.close()
                FileHandle.standardError.write(Data("native companion transport failed: \(error)\n".utf8))
                exit(1)
            }
        }
        app.run()
    }
    @MainActor static func until(line: Int = #line, _ predicate: () -> Bool) async throws {
        for _ in 0..<150 {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw NSError(domain: "companion-test", code: line)
    }
}
