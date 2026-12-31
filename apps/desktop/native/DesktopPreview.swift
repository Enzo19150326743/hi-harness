import AppKit
import Quartz
import WebKit

/// The chat page owns the tab and its toolbar. Only this sibling view loads external sites.
@MainActor final class DesktopPreview: NSObject, WKNavigationDelegate, WKUIDelegate {
    let id: String
    private weak var parent: WKWebView?
    private let container = NSView()
    private var content: NSView?
    private var snapshot: URL?
    private var bounds: CGRect?
    private var siteWidth: CGFloat?
    private var navigation: WKNavigation?
    private var ready = false
    private var pdf = false

    init(id: String, parent: WKWebView) {
        self.id = id
        self.parent = parent
    }

    static func allowsWebsite(_ url: URL?) -> Bool {
        guard let url, ["https", "http"].contains(url.scheme?.lowercased()),
              url.user == nil, url.password == nil, url.host?.isEmpty == false else { return false }
        return true
    }

    func layout(_ value: Any?) throws {
        if value is NSNull {
            bounds = nil
        } else {
            guard let rect = value as? [String: Double], let x = rect["left"], let y = rect["top"],
                  let w = rect["width"], let h = rect["height"], [x,y,w,h].allSatisfy({ $0.isFinite }),
                  x >= 0, y >= 0, w > 0, h > 0, x + w <= 1.001, y + h <= 1.001
            else { throw BridgeError(code: "invalid_request") }
            bounds = CGRect(x: x, y: y, width: w, height: h)
        }
        position()
    }

    private func position() {
        guard let content, let parent else { return }
        container.isHidden = !ready || bounds == nil
        guard let rect = bounds else { return }
        let frame = parent.frame
        container.frame = NSRect(x: frame.minX + rect.minX * frame.width,
                               y: frame.maxY - rect.maxY * frame.height,
                               width: rect.width * frame.width, height: rect.height * frame.height)
            .intersection(frame)
        content.frame = container.bounds
        if let siteWidth, let web = content as? WKWebView {
            web.pageZoom = max(0.5, min(1, web.bounds.width / siteWidth))
        }
    }

    func close() {
        if let web = content as? WKWebView {
            web.navigationDelegate = nil
            web.uiDelegate = nil
            web.stopLoading()
        }
        (content as? QLPreviewView)?.close()
        content?.removeFromSuperview()
        container.removeFromSuperview()
        content = nil
        if let snapshot {
            do { try FileManager.default.removeItem(at: snapshot) }
            catch { NSLog("Could not remove the document preview copy") }
            self.snapshot = nil
        }
        parent = nil
    }

    private func attach(_ view: NSView) {
        content = view
        position()
        container.wantsLayer = true
        container.layer?.masksToBounds = true
        container.clipsToBounds = true
        parent?.superview?.addSubview(container)
        container.addSubview(view)
    }

    private func browser() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = !pdf
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = !pdf
        attach(web)
        return web
    }

    func navigate(_ url: URL) throws {
        guard Self.allowsWebsite(url) else { throw BridgeError(code: "invalid_request") }
        browser().load(URLRequest(url: url, timeoutInterval: 30))
    }

    static func matches(_ bytes: Data, suffix: String) -> Bool {
        switch suffix {
        case "pdf": return bytes.starts(with: "%PDF-".utf8)
        case "pptx", "xlsx", "docx": return bytes.starts(with: [0x50, 0x4b, 3, 4])
        case "ppt", "xls", "doc": return bytes.starts(with: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
        default: return false
        }
    }

    func document(_ bytes: Data, name: String) throws {
        let suffix = (name as NSString).pathExtension.lowercased()
        guard Self.matches(bytes, suffix: suffix) else { throw BridgeError(code: "invalid_document") }
        if suffix == "pdf" {
            pdf = true
            browser().load(bytes, mimeType: "application/pdf", characterEncodingName: "", baseURL: URL(string: "about:blank")!)
            return
        }
        // Quick Look takes a URL. Keep its input independent of later path replacements.
        guard let preview = QLPreviewView(frame: .zero, style: .normal) else { throw BridgeError(code: "unavailable") }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        snapshot = directory
        let file = directory.appendingPathComponent(name)
        try bytes.write(to: file, options: .withoutOverwriting)
        attach(preview)
        preview.autostarts = true
        preview.previewItem = file as NSURL
        report(true)
    }

    private func report(_ success: Bool) {
        ready = success
        position()
        let host = (content as? WKWebView)?.url?.host ?? ""
        parent?.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('hh-preview', {detail: {previewId, status, host}}))",
            arguments: ["previewId": id, "status": success ? "ready" : "failed", "host": host],
            in: nil, in: .page, completionHandler: nil)
    }

    func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let blank = url?.absoluteString == "about:blank"
        let allowed = pdf ? blank : Self.allowsWebsite(url) || (action.targetFrame?.isMainFrame == false && blank)
        if action.targetFrame == nil {
            if allowed && action.navigationType == .linkActivated && !pdf { web.load(action.request) }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(allowed && !action.shouldPerformDownload ? .allow : .cancel)
    }

    func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let http = response.response as? HTTPURLResponse
        let attachment = http?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true
        let allowed = response.canShowMIMEType && !attachment
        decisionHandler(allowed ? .allow : .cancel)
        if !allowed && response.isForMainFrame { report(false) }
    }

    func webView(_ web: WKWebView, didCommit navigation: WKNavigation!) {
        self.navigation = navigation
        siteWidth = nil
        web.pageZoom = 1
        if pdf || ready { report(true) }
    }

    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        guard !pdf else { return }
        // Some sites finish an empty bootstrap document before redirecting. Keep the
        // loading indicator until content arrives or the renderer times out the tab.
        // Only measure layout in WebKit's isolated world, never pass page data to chat.
        web.callAsyncJavaScript("""
            const hasContent = () => document.contentType !== 'text/html' ||
                document.body?.offsetHeight > 0 ||
                document.body?.querySelector(':scope > :not(script, style, link, noscript)');
            if (!hasContent()) {
                await new Promise(resolve => {
                    const observer = new MutationObserver(() => {
                        if (!hasContent()) return;
                        observer.disconnect();
                        resolve();
                    });
                    observer.observe(document, {childList: true, subtree: true});
                });
            }
            return document.documentElement.scrollWidth;
            """, arguments: [:], in: nil, in: .defaultClient) { [weak self, weak web] result in
            guard let self, let web, self.content === web, self.navigation === navigation else { return }
            if case let .success(value) = result, let width = value as? CGFloat,
               width > web.bounds.width, web.bounds.width > 0 {
                self.siteWidth = width
            }
            self.report(true)
        }
    }

    func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    private func failed(_ error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { report(false) }
    }
    func webViewWebContentProcessDidTerminate(_ web: WKWebView) { report(false) }
    func webView(_ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
}
