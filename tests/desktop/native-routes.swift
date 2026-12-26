import Foundation

@main struct Main {
    static func main() {
        precondition(DesktopLocation.allowsHarnessInstallRoute(verb: "GET", path: "/v1/harness-installations/qwen-code/status"))
        precondition(DesktopLocation.allowsHarnessInstallRoute(verb: "POST", path: "/v1/harness-installations/qwen-code/install"))
        precondition(DesktopLocation.allowsHarnessInstallRoute(verb: "POST", path: "/v1/harness-installations/qwen-code/install/cancel"))
        precondition(DesktopLocation.allowsHarnessInstallRoute(verb: "POST", path: "/v1/harness-installations/claude-code/install/cancel"))
        precondition(!DesktopLocation.allowsHarnessInstallRoute(verb: "GET", path: "/v1/harness-installations/qwen-code/install/cancel"))
        precondition(!DesktopLocation.allowsHarnessInstallRoute(verb: "POST", path: "/v1/harness-installations/qwen-code/unknown"))
        precondition(!DesktopLocation.allowsHarnessInstallRoute(verb: "POST", path: "/v1/harness-installations/qwen-code/install/cancel/extra"))
        print("native harness install route checks passed")
    }
}
