import AppKit
import SwiftUI

private let companionInk = Color(red: 0.17, green: 0.21, blue: 0.28)
private let companionBlue = Color(red: 0.25, green: 0.43, blue: 0.82)
private let companionMuted = Color(red: 0.48, green: 0.51, blue: 0.56)

private struct CompanionGoalIcon: Shape {
    func path(in rect: CGRect) -> Path {
        // Same 24 × 24 geometry as the client's `goals` icon in components.tsx.
        var path = Path(roundedRect: CGRect(x: 3, y: 3, width: 18, height: 18), cornerRadius: 3)
        path.move(to: CGPoint(x: 7, y: 12))
        path.addLine(to: CGPoint(x: 10, y: 15))
        path.addLine(to: CGPoint(x: 17, y: 7))
        return path.applying(CGAffineTransform(a: rect.width / 24, b: 0, c: 0, d: rect.height / 24, tx: rect.minX, ty: rect.minY))
    }
}

struct CompanionPetView: View {
    @ObservedObject var model: DesktopCompanion
    @State private var pointerInside = false
    @State private var hovered = false
    private var labelScale: Double { min(model.petScale, 1) }
    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .topTrailing) {
                ZStack {
                    Ellipse().fill(companionBlue.opacity(hovered ? 0.06 : 0.11))
                        .frame(width: 52, height: 7).blur(radius: 4).offset(y: 44)
                    CompanionPetArtwork(
                        pets: model.pets, state: model.spriteState, eventKey: model.spriteEventKey,
                        onClick: { model.togglePanel() }, onDoubleClick: { model.open() }, onHover: { _ in }
                    )
                }.frame(width: 108, height: 108)
                if model.pendingCount > 0 {
                    Text("\(model.pendingCount)")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(.white)
                        .frame(minWidth: 21, minHeight: 21)
                        .background(model.pendingCount > 0 ? Color(red: 0.81, green: 0.48, blue: 0.29) : companionBlue, in: Circle())
                        .overlay(Circle().stroke(.white.opacity(0.9), lineWidth: 2))
                        .offset(x: -6, y: 9)
                } else if model.resultCount > 0 {
                    Circle().fill(companionBlue).frame(width: 10, height: 10)
                        .overlay(Circle().stroke(.white, lineWidth: 2)).offset(x: -12, y: 14)
                }
            }
            .scaleEffect(model.petScale)
            .frame(width: 108 * model.petScale, height: 108 * model.petScale)
            Button { model.togglePanel() } label: {
                HStack(spacing: 5 * labelScale) {
                    Circle().fill(model.connection == "connected" ? Color(red: 0.39, green: 0.64, blue: 0.52) : companionMuted).frame(width: 5 * labelScale, height: 5 * labelScale)
                    Text(hovered ? DesktopLanguage.text("查看消息", "View messages") : model.pendingCount > 0 ? DesktopLanguage.text("等你一下", "Waiting for you") : model.resultCount > 0 ? DesktopLanguage.text("有新结果", "New results") : model.runningCount > 0 ? DesktopLanguage.text("正在处理", "Working") : model.connection == "connected" ? model.agentName : DesktopLanguage.text("连接中", "Connecting"))
                        .lineLimit(1)
                }
                .font(.system(size: 10 * labelScale, weight: .medium))
                .foregroundStyle(.primary)
                .padding(.horizontal, 10 * labelScale).padding(.vertical, 5 * labelScale)
                .background(.thickMaterial, in: Capsule())
                .overlay(Capsule().stroke(.primary.opacity(0.12), lineWidth: labelScale))
            }.buttonStyle(.plain).accessibilityLabel(DesktopLanguage.openPetMessages)
                .opacity(model.petLabelAutoHide && !hovered ? 0 : 1)
                .allowsHitTesting(!model.petLabelAutoHide || hovered)
                .accessibilityHidden(model.petLabelAutoHide && !hovered)
        }
        .frame(width: model.petWindowSize.width, height: model.petWindowSize.height)
        .contentShape(Rectangle())
        .onHover { pointerInside = $0 }
        .task(id: pointerInside) {
            if !pointerInside && hovered {
                do { try await Task.sleep(for: companionHoverExitDelay) } catch { return }
            }
            hovered = pointerInside
        }
        .contextMenu {
            Button(DesktopLanguage.text("打开主聊", "Open Main Chat")) { model.open() }
            Button(model.isMuted ? DesktopLanguage.text("恢复提醒", "Resume notifications") : DesktopLanguage.text("安静一小时", "Mute for one hour")) { model.mute() }
            Button(DesktopLanguage.text("管理宠物…", "Manage pets…")) { model.managePets() }
            Button(model.petVisibilityMenuTitle) { model.togglePetVisibility() }
        }
    }
}

struct CompanionSpeechView: View {
    @ObservedObject var model: DesktopCompanion
    var body: some View {
        if let speech = model.speech {
            VStack(alignment: .trailing, spacing: -2) {
                if model.speechBelowPet { tail(up: true) }
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(model.agentName).font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
                        Spacer()
                        Button { model.dismissSpeech() } label: {
                            Image(systemName: "xmark").font(.system(size: 10, weight: .medium)).frame(width: 20, height: 20)
                        }.buttonStyle(.plain).foregroundStyle(.secondary)
                            .help(DesktopLanguage.text("收起提醒，事项会保留", "Dismiss the reminder. The task will remain.")).accessibilityLabel(DesktopLanguage.text("收起桌宠提醒", "Dismiss pet reminder"))
                    }
                    Text(speech.title).font(.system(size: 13, weight: .medium)).lineLimit(2)
                    if let detail = speech.body(previews: model.showNotificationPreviews) {
                        Text(detail).font(.system(size: 11)).foregroundStyle(companionMuted).lineSpacing(2).lineLimit(2)
                    }
                    Button { model.openSpeech() } label: {
                        HStack(spacing: 5) {
                            Text(DesktopLanguage.text("去看看", "View"))
                            Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .medium))
                        }.font(.system(size: 11, weight: .medium)).foregroundStyle(companionBlue)
                    }.buttonStyle(.plain).accessibilityLabel(DesktopLanguage.text("去看看，打开 hi harness 并标为已读", "Open hi harness and mark as read"))
                }
                .padding(.horizontal, 14).padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.white, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(companionInk.opacity(0.14), lineWidth: 1))
                if !model.speechBelowPet { tail(up: false) }
            }
            .foregroundStyle(companionInk)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .frame(width: 248, height: speech.items.count > 1 ? 116 : 148)
            .preferredColorScheme(.light)
            .shadow(color: .black.opacity(0.08), radius: 6, y: 3)
            .onHover { model.speechHover($0) }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(DesktopLanguage.text("\(model.agentName) 的桌宠提醒", "Pet reminder from \(model.agentName)"))
        }
    }
    private func tail(up: Bool) -> some View {
        Image(systemName: up ? "arrowtriangle.up.fill" : "arrowtriangle.down.fill")
            .font(.system(size: 14)).foregroundStyle(.white)
            .padding(.trailing, 24)
    }
}

private struct CompanionRow: View {
    let item: CompanionItem
    @ObservedObject var model: DesktopCompanion
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { model.open(item) } label: {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: item.symbol)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(item.requiresAction ? Color(red: 0.68, green: 0.43, blue: 0.25) : companionBlue)
                        .frame(width: 30, height: 30)
                        .background(item.requiresAction ? Color(red: 0.97, green: 0.93, blue: 0.87) : companionBlue.opacity(0.07), in: RoundedRectangle(cornerRadius: 10))
                    VStack(alignment: .leading, spacing: 6) {
                        Text(item.displaySource)
                            .font(.system(size: 10, weight: .medium)).foregroundStyle(companionMuted).lineLimit(1)
                        Text(item.displayTitle).font(.system(size: 13, weight: .medium)).foregroundStyle(companionInk).lineLimit(2)
                        if let context = model.confirmationContexts[item.key] {
                            Text(verbatim: context).font(.system(size: 12)).foregroundStyle(companionInk)
                                .fixedSize(horizontal: false, vertical: true)
                        } else {
                            Text(item.displaySummary).font(.system(size: 12)).foregroundStyle(companionMuted).lineSpacing(3).lineLimit(2)
                        }
                    }
                    Spacer(minLength: 0)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)
            HStack {
                Button { model.open(item) } label: {
                    HStack(spacing: 4) {
                        Text(item.kind == "approval" ? DesktopLanguage.text("查看请求", "Review request") : item.requiresAction ? DesktopLanguage.text("查看详情", "View details") : DesktopLanguage.text("查看结果", "View result"))
                        Image(systemName: "arrow.up.right").font(.system(size: 8, weight: .medium))
                    }.foregroundStyle(companionBlue)
                }
                Spacer()
                if model.submittedApprovals.contains(item.key) {
                    Text(DesktopLanguage.text("已提交", "Submitted")).foregroundStyle(companionMuted)
                } else if model.confirmationContexts[item.key] != nil {
                    Button(model.confirming == item.key ? DesktopLanguage.text("确认中…", "Approving…") : DesktopLanguage.text("确认一次", "Approve once")) {
                        model.confirmOnce(item)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.small).tint(companionBlue)
                    .disabled(model.confirming != nil || model.connection != "connected" || model.confirmationFailures.contains(item.key))
                }
                if item.canDismiss {
                    Button(DesktopLanguage.text("不再提醒", "Dismiss reminder"), action: { model.dismissReminder(item) })
                        .foregroundStyle(companionMuted)
                        .help(DesktopLanguage.text("仅关闭这条提醒，执行记录仍保留在会话中。", "This dismisses the reminder. The session keeps the run record."))
                }
            }.buttonStyle(.plain).font(.system(size: 10, weight: .medium))
                .padding(.leading, 42).padding(.top, 2)
            if model.confirmationFailures.contains(item.key) {
                Text(DesktopLanguage.text("未能确认结果，请查看请求。", "Could not verify approval. Review the request."))
                    .font(.system(size: 11)).foregroundStyle(.red).padding(.leading, 42)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.white.opacity(0.8), in: RoundedRectangle(cornerRadius: 15))
        .overlay(RoundedRectangle(cornerRadius: 15).stroke(companionInk.opacity(0.045), lineWidth: 1))
    }
}
struct CompanionPanelView: View {
    @ObservedObject var model: DesktopCompanion
    @State private var closeHovered = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 9) {
                CompanionPetArtwork(pets: model.pets, state: model.spriteState, eventKey: model.spriteEventKey, onClick: {}, onHover: { _ in }).frame(width: 32, height: 35)
                Text(model.agentName).font(.system(size: 12, weight: .semibold))
                Spacer()
                if model.preview {
                    Menu {
                        Button(DesktopLanguage.text("安静陪伴", "Idle")) { model.setPreview("idle") }
                        Button(DesktopLanguage.text("正在处理", "Working")) { model.setPreview("working") }
                        Button(DesktopLanguage.text("需要你处理", "Needs your attention")) { model.setPreview("attention") }
                        Button(DesktopLanguage.text("异常提醒", "Error")) { model.setPreview("failed") }
                        Button(DesktopLanguage.text("有新结果", "New results")) { model.setPreview("result") }
                        Button(DesktopLanguage.text("连接中断", "Offline")) { model.setPreview("offline") }
                    } label: { Text(DesktopLanguage.text("外观预览", "Preview animations")).font(.system(size: 10)) }
                    .menuStyle(.borderlessButton).fixedSize()
                }
                Menu {
                    Button(model.isMuted ? DesktopLanguage.text("恢复提醒", "Resume notifications") : DesktopLanguage.text("安静一小时", "Mute for one hour")) { model.mute() }
                    Toggle(DesktopLanguage.text("系统通知", "System notifications"), isOn: Binding(get: { model.notificationsEnabled }, set: { model.setNotifications($0) }))
                    Toggle(DesktopLanguage.text("新结果提醒", "Notify about new results"), isOn: Binding(get: { model.resultNotificationsEnabled }, set: { model.setResultNotifications($0) }))
                    Toggle(DesktopLanguage.text("通知中显示内容预览", "Show previews in notifications"), isOn: Binding(get: { model.showNotificationPreviews }, set: { model.setNotificationPreviews($0) }))
                    Button(DesktopLanguage.text("管理宠物…", "Manage pets…")) { model.managePets() }
                    Button(model.petVisibilityMenuTitle) { model.togglePetVisibility() }
                } label: { Image(systemName: "ellipsis").frame(width: 24, height: 24) }
                .menuStyle(.borderlessButton).fixedSize()
                .accessibilityLabel(DesktopLanguage.text("桌宠设置", "Pet settings"))
                .help(DesktopLanguage.text("桌宠设置", "Pet settings"))
                CompanionUsageButton(usage: model.usage)
                Button { model.dismissUsageOrPanel() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(closeHovered ? companionInk : companionMuted)
                        .frame(width: 36, height: 36)
                        .background(companionInk.opacity(closeHovered ? 0.09 : 0), in: RoundedRectangle(cornerRadius: 9))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { closeHovered = $0 }
                .accessibilityLabel(DesktopLanguage.text("收起面板", "Close panel"))
                .help(DesktopLanguage.text("收起面板", "Close panel"))
            }
            .foregroundStyle(companionInk).padding(.horizontal, 23).padding(.top, 19)

            Rectangle().fill(companionInk.opacity(0.07)).frame(height: 1).padding(.horizontal, 24).padding(.top, 17)

            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if !model.preview && !model.notificationsEnabled {
                        Button { model.setNotifications(true) } label: {
                            Label(DesktopLanguage.text("开启系统通知，离开 hi harness 也能收到提醒", "Enable system notifications to receive reminders outside hi harness"), systemImage: "bell")
                                .font(.system(size: 11)).foregroundStyle(companionBlue)
                        }.buttonStyle(.plain).padding(.bottom, 6)
                    }
                    if !model.notificationError.isEmpty {
                        Text(model.notificationError).font(.system(size: 11)).foregroundStyle(Color.brown).padding(.bottom, 4)
                    }
                    if model.noticeExpired {
                        Text(DesktopLanguage.text("这条提醒已处理或已失效。", "This reminder was handled or has expired."))
                            .font(.system(size: 12)).foregroundStyle(companionMuted)
                    }
                    if !model.noticeExpired && model.items.isEmpty && (model.runningCount == 0 || model.connection != "connected") {
                        VStack(spacing: 12) {
                            Image(systemName: model.connection == "offline" ? "wifi.slash" : model.runningCount > 0 ? "ellipsis" : "leaf")
                                .font(.system(size: 24, weight: .ultraLight)).foregroundStyle(companionBlue.opacity(0.65))
                            Text(model.connection == "offline" ? DesktopLanguage.text("正在尝试重新连接", "Reconnecting…") : model.connection == "signed-out" ? DesktopLanguage.text("打开主聊，登录你的账号", "Open Main Chat and sign in") : model.runningCount > 0 ? DesktopLanguage.text("正在处理 \(model.runningCount) 项工作", "Working on \(model.runningCount) tasks") : DesktopLanguage.text("此刻，没有需要操心的事", "Nothing needs your attention right now."))
                                .font(.system(size: 12)).foregroundStyle(companionInk)
                            if model.connection == "offline" {
                                Text(DesktopLanguage.text("已接纳工作的结果，请在恢复连接后核对。", "Check results for accepted work after reconnecting."))
                                    .font(.system(size: 10)).foregroundStyle(companionMuted).multilineTextAlignment(.center)
                            } else if model.queuedCount > 0 {
                                Text(DesktopLanguage.text("还有 \(model.queuedCount) 项等待处理", "Queued tasks: \(model.queuedCount)"))
                                    .font(.system(size: 10)).foregroundStyle(companionMuted)
                            }
                        }.frame(maxWidth: .infinity).padding(.vertical, 38)
                    } else {
                        if model.pendingCount > 0 {
                            sectionLabel(DesktopLanguage.text("需要你处理", "Needs your attention"), count: model.pendingCount)
                            ForEach(model.items.filter(\.requiresAction)) { item in
                                CompanionRow(item: item, model: model)
                            }
                        }
                        if model.resultCount > 0 {
                            HStack {
                                sectionLabel(DesktopLanguage.text("新结果", "New results"), count: model.resultCount)
                                Spacer()
                                Button(DesktopLanguage.text("标为已读", "Mark as read")) { model.markResultsRead() }.font(.system(size: 10)).buttonStyle(.plain).foregroundStyle(companionMuted)
                            }.padding(.top, model.pendingCount > 0 ? 8 : 0)
                            ForEach(model.items.filter { !$0.requiresAction }) { item in
                                CompanionRow(item: item, model: model)
                            }
                        }
                    }
                    if model.connection == "connected", model.runningCount > 0 {
                        VStack(alignment: .leading, spacing: 12) {
                            sectionLabel(DesktopLanguage.text("正在处理", "Working"), count: model.runningCount)
                            ForEach(model.activeWork) { work in
                                HStack(spacing: 8) {
                                    if work.goalId != nil {
                                        CompanionGoalIcon().stroke(companionInk, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
                                            .frame(width: 18, height: 18).padding(4)
                                            .background(companionInk.opacity(0.05), in: Circle())
                                    } else {
                                        Image(systemName: "bubble.left").frame(width: 26, height: 26)
                                    }
                                    Text(work.goalId == nil ? DesktopLanguage.text("主聊", "Main Chat") : "Goal · \(work.title)")
                                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                                }.font(.system(size: 12, weight: .medium)).foregroundStyle(companionInk)
                            }
                            if model.queuedCount > 0 {
                                Text(DesktopLanguage.text("还有 \(model.queuedCount) 项等待处理", "Queued tasks: \(model.queuedCount)")).font(.system(size: 10)).foregroundStyle(companionMuted)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(15)
                        .background(.white.opacity(0.7), in: RoundedRectangle(cornerRadius: 14))
                    }
                }.padding(.horizontal, 22).padding(.top, 17).padding(.bottom, 18)
            }.scrollIndicators(.hidden)

            VStack(spacing: 13) {
                Button { model.open() } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "bubble.left").font(.system(size: 12))
                        Text(DesktopLanguage.text("和 \(model.agentName) 聊聊", "Chat with \(model.agentName)")).font(.system(size: 12, weight: .medium))
                        Spacer()
                        Image(systemName: "arrow.up.right").font(.system(size: 10))
                    }.foregroundStyle(companionInk).padding(.horizontal, 15).padding(.vertical, 13)
                    .background(.white.opacity(0.85), in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(companionInk.opacity(0.08), lineWidth: 1))
                }.buttonStyle(.plain)
                if model.preview || model.isMuted {
                    Text(model.preview ? DesktopLanguage.text("仅预览外观 · 示例事项", "Preview · Sample tasks") : DesktopLanguage.text("安静一小时，事项会保留", "Muted for one hour. Tasks will remain."))
                        .font(.system(size: 9)).foregroundStyle(companionMuted)
                }
            }.padding(.horizontal, 22).padding(.bottom, 20).padding(.top, 9)
        }
        .frame(width: 352, height: 380)
        .background {
            ZStack {
                RoundedRectangle(cornerRadius: 23).fill(.ultraThinMaterial)
                RoundedRectangle(cornerRadius: 23).fill(Color(red: 0.98, green: 0.975, blue: 0.96).opacity(0.94))
                RadialGradient(colors: [Color(red: 0.82, green: 0.89, blue: 1).opacity(0.4), .clear], center: .topTrailing, startRadius: 0, endRadius: 250)
                    .clipShape(RoundedRectangle(cornerRadius: 23))
            }
        }
        .overlay(RoundedRectangle(cornerRadius: 23).stroke(.white.opacity(0.8), lineWidth: 1))
        .overlay { CompanionUsageOverlay(usage: model.usage) }
        .clipShape(RoundedRectangle(cornerRadius: 23))
        .preferredColorScheme(.light)
        .onExitCommand { model.dismissUsageOrPanel() }
    }
    private func sectionLabel(_ title: String, count: Int) -> some View {
        HStack(spacing: 6) {
            Text(title).font(.system(size: 10, weight: .medium)).foregroundStyle(companionMuted)
            Text("\(count)").font(.system(size: 9, weight: .medium, design: .rounded)).foregroundStyle(companionMuted.opacity(0.8))
        }
    }
}

private struct CompanionPetArtwork: View {
    @ObservedObject var pets: DesktopPets
    let state: CompanionSpriteState
    let eventKey: String?
    var onClick: () -> Void
    var onDoubleClick: (() -> Void)? = nil
    var onHover: (Bool) -> Void
    var body: some View {
        if let resource = pets.resource {
            CompanionSpriteArtwork(resource: resource, state: state, eventKey: eventKey, onClick: onClick, onDoubleClick: onDoubleClick, onHover: onHover)
        } else {
            Image(systemName: "pawprint").accessibilityLabel(DesktopLanguage.text("宠物无法加载", "Could not load pet")).help(pets.notice)
        }
    }
}
