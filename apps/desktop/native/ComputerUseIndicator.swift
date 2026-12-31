import AppKit

@MainActor private final class ComputerUsePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        frameRect
    }
}

// All geometry here is in AppKit points, including displays left of or above the primary display.
struct ComputerUseIndicatorLayout: Equatable {
    let frame: CGRect
    let outline: CGRect
    let badge: CGRect?
    let exclusions: [CGRect]

    init?(target: CGRect, screen: CGRect, covering: [CGRect], badgeSize: CGSize) {
        let visible = target.intersection(screen)
        guard !visible.isEmpty, !covering.contains(where: { $0.contains(visible) }) else { return nil }
        // Keep a thin outline visible even when a maximized window reaches the screen edges.
        let ring = target.insetBy(dx: -1.5, dy: -1.5).intersection(screen.insetBy(dx: 1.5, dy: 1.5))
        guard !ring.isEmpty else { return nil }
        let width = badgeSize.width, height = badgeSize.height
        let x = (visible.midX - width / 2).rounded(), y = (visible.midY - height / 2).rounded()
        let candidates = [
            CGRect(x: x, y: target.maxY + 6, width: width, height: height),
            CGRect(x: x, y: target.minY - height - 6, width: width, height: height),
            CGRect(x: target.maxX + 6, y: y, width: width, height: height),
            CGRect(x: target.minX - width - 6, y: y, width: width, height: height),
        ]
        // Keep the label outside the content, next to an exposed part of the target.
        let placement = candidates.first { candidate in
            screen.contains(candidate) && !covering.contains { $0.intersects(candidate.insetBy(dx: -8, dy: -8)) }
        }
        let bounds = ring.insetBy(dx: -2, dy: -2).union(placement ?? .null).intersection(screen).integral
        guard !bounds.isEmpty else { return nil }
        func local(_ rect: CGRect) -> CGRect { rect.offsetBy(dx: -bounds.minX, dy: -bounds.minY) }
        frame = bounds
        outline = local(ring)
        badge = placement.map(local)
        exclusions = covering.map { $0.insetBy(dx: -4, dy: -4) }.filter { $0.intersects(bounds) }.map(local)
    }
}

@MainActor private final class ComputerUseIndicatorView: NSView {
    var layoutInfo: ComputerUseIndicatorLayout?
    let title: NSAttributedString
    let badgeSize: CGSize

    init(label: String) {
        title = NSAttributedString(string: label, attributes: [
            .font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.white,
        ])
        badgeSize = CGSize(width: ceil(title.size().width) + 22, height: 24)
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { nil }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext, let layoutInfo else { return }
        context.clear(bounds)
        // Clip each occluder independently. A single even-odd path would reveal their intersections.
        for exclusion in layoutInfo.exclusions {
            context.addRect(bounds)
            context.addRect(exclusion)
            context.clip(using: .evenOdd)
        }
        let border = NSBezierPath(roundedRect: layoutInfo.outline, xRadius: 13, yRadius: 13)
        NSColor.white.withAlphaComponent(0.7).setStroke()
        border.lineWidth = 3
        border.stroke()
        NSColor.systemBlue.setStroke()
        border.lineWidth = 1.75
        border.stroke()
        guard let badge = layoutInfo.badge else { return }
        NSColor(srgbRed: 0.10, green: 0.35, blue: 0.81, alpha: 1).setFill()
        NSBezierPath(roundedRect: badge, xRadius: 12, yRadius: 12).fill()
        title.draw(at: CGPoint(x: badge.minX + 11, y: (badge.midY - title.size().height / 2).rounded()))
    }
}

@MainActor final class ComputerUseIndicator {
    private let label: String
    private var cursorPID: pid_t?
    var didLoseWindow: (() -> Void)?
    private var panel: ComputerUsePanel?
    private var target: ComputerUseWindow?
    private var monitor: Task<Void, Never>?

    init(label: String = DesktopLanguage.text("小嗨正在操作", "Hi is working")) {
        self.label = label
    }

    deinit { monitor?.cancel() }

    func show(_ window: ComputerUseWindow, cursorPID: pid_t?) {
        if target?.id == window.id, target?.pid == window.pid, target?.frame == window.frame,
           self.cursorPID == cursorPID { return }
        hide()
        self.cursorPID = cursorPID
        let panel = ComputerUsePanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                                     backing: .buffered, defer: false)
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isMovable = false
        panel.isFloatingPanel = false
        panel.level = .normal
        panel.animationBehavior = .none
        panel.isExcludedFromWindowsMenu = true
        panel.isRestorable = false
        panel.setAccessibilityElement(false)
        panel.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
        let view = ComputerUseIndicatorView(label: label)
        panel.contentView = view
        self.panel = panel
        target = window
        guard refresh(window, panel, view) else { lostWindow(); return }
        monitor = Task { [weak self] in
            defer { panel.orderOut(nil) }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
                guard let self, self.panel === panel else { return }
                if !self.refresh(window, panel, view) { self.lostWindow(); return }
            }
        }
    }

    private func lostWindow() {
        hide()
        didLoseWindow?()
    }

    func hide() {
        monitor?.cancel()
        monitor = nil
        panel?.orderOut(nil)
        panel = nil
        target = nil
        cursorPID = nil
    }

    private func refresh(_ window: ComputerUseWindow, _ panel: ComputerUsePanel, _ view: ComputerUseIndicatorView) -> Bool {
        let windows = ComputerUseWindow.visibleWindows()
        let number = kCGWindowNumber as String
        guard window.matches(window, visible: windows),
              let index = windows.firstIndex(where: { $0[number] as? UInt32 == window.id }),
              let top = NSScreen.screens.first?.frame.maxY else { return false }
        func appKit(_ rect: CGRect) -> CGRect {
            CGRect(x: rect.minX, y: top - rect.maxY, width: rect.width, height: rect.height)
        }
        let frame = appKit(window.frame)
        func area(_ screen: CGRect) -> CGFloat {
            let intersection = frame.intersection(screen)
            return intersection.width * intersection.height
        }
        guard let screen = NSScreen.screens.map(\.visibleFrame).max(by: { area($0) < area($1) }),
              screen.intersects(frame) else { return false }
        let panelID = panel.windowNumber
        let above = windows[..<index].filter {
            // The official cursor has a transparent, display-sized window at normal level.
            $0[kCGWindowOwnerPID as String] as? pid_t != cursorPID &&
            $0[kCGWindowLayer as String] as? Int == 0 && ($0[kCGWindowAlpha as String] as? Double ?? 1) > 0
        }
        let covering = above.compactMap { item -> CGRect? in
            guard item[number] as? Int != panelID,
                  let bounds = item[kCGWindowBounds as String] as? [String: Any],
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
            return appKit(rect)
        }
        guard let layout = ComputerUseIndicatorLayout(target: frame, screen: screen, covering: covering, badgeSize: view.badgeSize)
        else {
            if panel.isVisible { panel.orderOut(nil) }
            return true
        }
        if view.layoutInfo != layout {
            view.layoutInfo = layout
            if panel.frame != layout.frame { panel.setFrame(layout.frame, display: false) }
            view.needsDisplay = true
            view.displayIfNeeded()
        }
        if !panel.isVisible || above.last?[number] as? Int != panelID {
            panel.order(.above, relativeTo: Int(window.id))
        }
        return true
    }
}
