using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace HH.Desktop.Windows;

// This control never gets the application transport, host objects or initialization scripts.
internal sealed class WindowsPreview(Grid panel, string folder, CoreWebView2 parent)
{
    private Guid? active;
    private HwndHost? content;
    private Rect? bounds;
    private bool ready;

    internal void Close()
    {
        active = null;
        ready = false;
        if (content == null) return;
        var view = content;
        content = null;
        panel.Children.Remove(view);
        view.Dispose();
    }

    internal async Task Handle(string value, InstalledRuntime? runtime, Func<bool> current)
    {
        using var input = JsonDocument.Parse(value);
        var args = input.RootElement;
        var id = args.GetProperty("previewId").GetGuid();
        var operation = args.GetProperty("operation").GetString();
        if (operation == "close") { if (active == id) Close(); return; }
        if (operation == "layout") { if (active == id) Layout(args); return; }
        if (operation != "open") throw new InvalidDataException();
        Close();
        active = id;
        bool Current() => current() && active == id;
        try {
            Layout(args);
            if (args.TryGetProperty("url", out var url)) {
                if (!Website(url.GetString())) throw new InvalidDataException();
                await Browser(id, url.GetString()!, null);
                return;
            }
            if (runtime == null) throw new InvalidDataException();
            var path = await WindowsChatFiles.DocumentPath(runtime, args, Current);
            if (!Current()) return;
            var extension = Path.GetExtension(path).ToLowerInvariant();
            using var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (file.Length is <= 0 or > 20 * 1024 * 1024) throw new InvalidDataException();
            var header = new byte[8];
            await file.ReadExactlyAsync(header);
            if (!Current()) return;
            if (extension == ".pdf" && header.AsSpan().StartsWith("%PDF-"u8)) {
                file.Position = 0;
                var data = new byte[file.Length];
                await file.ReadExactlyAsync(data);
                if (Current()) await Browser(id, "https://preview.invalid/document.pdf", data);
                return;
            }
            bool office = extension switch {
                ".pptx" or ".xlsx" or ".docx" => header.AsSpan().StartsWith("PK\u0003\u0004"u8),
                ".ppt" or ".xls" or ".doc" => header.AsSpan().SequenceEqual(new byte[] {0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1}),
                _ => false
            };
            if (!office) throw new InvalidDataException();
            var preview = new OfficePreview();
            Attach(preview);
            preview.LoadDocument(path);
            Report(id, true);
        } catch {
            if (active == id) Close();
            throw;
        }
    }

    private static bool Website(string? value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var url) && url.Scheme is "https" or "http" &&
        url.Host.Length > 0 && url.UserInfo.Length == 0 && url.Host != InstalledRuntime.Origin.Host;

    private async Task Browser(Guid id, string address, byte[]? pdf)
    {
        var view = new WebView2 { CreationProperties = new CoreWebView2CreationProperties {
            UserDataFolder = folder, ProfileName = "Preview", IsInPrivateModeEnabled = true
        }, AllowExternalDrop = false };
        Attach(view);
        await view.EnsureCoreWebView2Async();
        if (active != id) return;
        var core = view.CoreWebView2;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsScriptEnabled = pdf == null;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.AreDefaultScriptDialogsEnabled = false;
        core.NavigationStarting += (_, args) =>
            args.Cancel = pdf == null ? !Website(args.Uri) : args.Uri != address;
        core.LaunchingExternalUriScheme += (_, args) => args.Cancel = true;
        core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
        core.DownloadStarting += (_, args) => { args.Cancel = true; Report(id, false); };
        core.NewWindowRequested += (_, args) => {
            args.Handled = true;
            if (args.IsUserInitiated && pdf == null && Website(args.Uri)) core.Navigate(args.Uri);
        };
        if (pdf != null) {
            core.AddWebResourceRequestedFilter("https://preview.invalid/*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, args) => {
                if (args.Request.Uri == address && args.Request.Method == "GET")
                    args.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(pdf, false), 200, "OK",
                        "Content-Type: application/pdf\r\nContent-Disposition: inline\r\nCache-Control: no-store");
            };
        }
        core.NavigationCompleted += (_, args) => {
            if (active != id || args.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            Report(id, args.IsSuccess, pdf == null && Uri.TryCreate(core.Source, UriKind.Absolute, out var url) ? url.Host : null);
        };
        core.ProcessFailed += (_, args) => {
            if (args.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or
                CoreWebView2ProcessFailedKind.RenderProcessExited) Report(id, false);
        };
        core.Navigate(address);
    }

    private void Report(Guid id, bool success, string? host = null)
    {
        if (active != id) return;
        ready = success;
        Position();
        parent.PostWebMessageAsJson(JsonSerializer.Serialize(new {
            previewId = id, status = success ? "ready" : "failed", host
        }));
    }

    private void Layout(JsonElement args)
    {
        var rect = args.GetProperty("bounds");
        bounds = null;
        if (rect.ValueKind != JsonValueKind.Null) {
            var left = rect.GetProperty("left").GetDouble();
            var top = rect.GetProperty("top").GetDouble();
            var w = rect.GetProperty("width").GetDouble();
            var h = rect.GetProperty("height").GetDouble();
            if (left < 0 || top < 0 || w <= 0 || h <= 0 || left + w > 1.001 || top + h > 1.001)
                throw new InvalidDataException();
            bounds = new Rect(left, top, w, h);
        }
        Position();
    }

    private void Attach(HwndHost view)
    {
        content = view;
        view.HorizontalAlignment = HorizontalAlignment.Left;
        view.VerticalAlignment = VerticalAlignment.Top;
        Position();
        panel.Children.Add(view);
        panel.UpdateLayout();
    }

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);

    internal void Position()
    {
        if (content == null) return;
        content.Visibility = ready && bounds != null ? Visibility.Visible : Visibility.Hidden;
        if (bounds is not { } rect) return;
        content.Width = rect.Width * panel.ActualWidth;
        content.Height = rect.Height * panel.ActualHeight;
        content.Margin = new Thickness(rect.Left * panel.ActualWidth, rect.Top * panel.ActualHeight, 0, 0);
        // Both views own Win32 child windows, whose z-order is independent of the WPF visual tree.
        if (ready && content.Handle != IntPtr.Zero)
            SetWindowPos(content.Handle, IntPtr.Zero, 0, 0, 0, 0, 0x13); // no move, resize or activation
    }
}
