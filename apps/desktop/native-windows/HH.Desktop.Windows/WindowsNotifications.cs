using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using Windows.ApplicationModel;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

namespace HH.Desktop.Windows;

// The permission and app selection are independent. Only the signed-in owner can
// deliver through the private pipe, which checks its revision again at the gateway.
internal sealed class WindowsNotifications : IDisposable
{
    private sealed record Source(string Name, DateTimeOffset Since);
    private sealed record Preview(string id, string appId, string appName, string timestamp, string title, string subtitle, string text);
    private sealed record Ledger(Dictionary<string, Source> Apps, Dictionary<string, Preview> Pending, HashSet<string> Seen);
    private readonly InstalledRuntime runtime;
    private readonly Dispatcher dispatcher;
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(5) };
    private readonly SemaphoreSlim serial = new(1);
    private CancellationTokenSource epoch = new();
    private UserNotificationListener? listener;
    private int scheduled;
    private bool subscribed, disposed, configuring, connected;
    private string? revision, file, toastGroup;
    private readonly DesktopWindow owner;
    private DateTimeOffset nextPresence;
    private string? contextRevision, conversation, task;
    internal void ClearContext() { contextRevision = conversation = task = null; nextPresence = default; }
    internal void SetContext(JsonElement obj) {
        string? Read(string field) => obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(field, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        var identity = Read("identity");
        if (identity == null || (revision != null && identity != revision)) return;
        if (contextRevision != identity) ClearContext();
        contextRevision = identity;
        if (Read("method") == "companionContext") conversation = Read("conversationId") is {Length: >0 and <=160} id ? id : null;
        if (Read("method") == "companionTaskContext") task = Read("taskId") is {Length: >0 and <=256} tid ? tid : null;
        nextPresence = default;
    }
    internal bool ToastEnabled => file != null && File.Exists(file + ".toast");
    internal void SetToastEnabled(bool enabled)
    {
        if (file == null) return;
        if (enabled) File.WriteAllText(file + ".toast", "");
        else File.Delete(file + ".toast");
        owner.Pets?.ToastPreferenceChanged(enabled);
    }
    private Ledger ledger = Empty();
    private DateTimeOffset since = DateTimeOffset.UtcNow;
    private readonly string device;
    internal string Phase { get; private set; } = "offline";
    internal int SourceCount => ledger.Apps.Count;
    internal string? Revision => revision;
    private static Ledger Empty() => new(new(), new(), new());
    private static string Hash(object value) => Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));

    internal WindowsNotifications(InstalledRuntime runtime, DesktopWindow owner)
    {
        this.runtime = runtime;
        this.owner = owner;
        dispatcher = owner.Dispatcher;
        device = runtime.PairedDevice ?? throw new InvalidOperationException("notification_device_required");
        runtime.ScopeChanged += Reset;
        timer.Tick += (_, _) => Tick();
        timer.Start();
        Tick();
    }

    internal void Reset(bool disconnected)
    {
        try
        {
            if (disconnected && ledger.Pending.Count > 0)
            {
                ledger.Pending.Clear();
                Save();
            }
        }
        finally { ResetScope(true); }
    }

    private void ResetScope(bool refresh)
    {
        epoch.Cancel();
        epoch.Dispose();
        epoch = new();
        if (toastGroup != null && ToastEnabled) {
            try { ToastNotificationManager.History.RemoveGroup(toastGroup); }
            catch (System.Runtime.InteropServices.COMException) { Console.Error.WriteLine("toast_history_unavailable"); }
        }
        revision = file = toastGroup = null;
        connected = false;
        ClearContext();
        ledger = Empty();
        since = DateTimeOffset.UtcNow;
        Phase = "offline";
        Unsubscribe();
        if (refresh && !disposed) dispatcher.BeginInvoke(Tick);
    }

    private async Task Bind(CancellationToken token)
    {
        if (revision != null) return;
        var result = await runtime.Request("/hh-account/session", null, null, token);
        token.ThrowIfCancellationRequested();
        if (result.GetProperty("session").ValueKind != JsonValueKind.Object) return;
        var session = result.GetProperty("session");
        var account = session.GetProperty("account");
        var key = Hash(new[] { result.GetProperty("serviceId").GetString(), account.GetProperty("tenantId").GetString(),
            account.GetProperty("accountId").GetString(), session.GetProperty("agent").GetProperty("agentId").GetString(), device, "windows-local" });
        var path = Path.Combine(runtime.Data, "notifications-" + key + ".dpapi");
        var state = File.Exists(path) ? JsonSerializer.Deserialize<Ledger>(ProtectedData.Unprotect(File.ReadAllBytes(path),
            null, DataProtectionScope.CurrentUser)) ?? throw new InvalidDataException() : Empty();
        ledger = state;
        file = path;
        toastGroup = key[..16];
        revision = result.GetProperty("revision").GetString();
    }

    private void Save(Ledger? next = null)
    {
        if (file == null) throw new InvalidOperationException();
        next ??= ledger;
        var bytes = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(next), null, DataProtectionScope.CurrentUser);
        File.WriteAllBytes(file + ".tmp", bytes);
        File.Move(file + ".tmp", file, true);
        ledger = next;
    }

    private UserNotificationListener Listener => listener ??= UserNotificationListener.Current;
    private void Changed(UserNotificationListener sender, UserNotificationChangedEventArgs args)
    {
        if (Interlocked.Exchange(ref scheduled, 1) == 0)
            dispatcher.BeginInvoke(() => { Interlocked.Exchange(ref scheduled, 0); Tick(); });
    }
    private void Unsubscribe()
    {
        if (subscribed) { listener!.NotificationChanged -= Changed; subscribed = false; }
    }

    private bool IsConnected(JsonElement catalog) => catalog.EnumerateArray().Any(c =>
        c.GetProperty("connectionId").GetString() == runtime.PairedConnection && c.GetProperty("state").GetString() == "connected");

    private async void Tick()
    {
        if (disposed || !serial.Wait(0)) return;
        var token = epoch.Token;
        try
        {
            await Bind(token);
            if (revision == null) return;
            await Task.WhenAll(SyncCapture(token), SyncPresence(token));
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        catch (HttpRequestException error) when (error.StatusCode is System.Net.HttpStatusCode.Unauthorized
            or System.Net.HttpStatusCode.Conflict or System.Net.HttpStatusCode.Forbidden) { ResetScope(false); }
        catch (Exception error) { Phase = "offline"; Console.Error.WriteLine("notification_sync: " + error.GetType().Name); }
        finally { serial.Release(); }
    }

    private async Task SyncPresence(CancellationToken token)
    {
        var now = DateTimeOffset.UtcNow;
        if (now < nextPresence) return;
        var presence = new Dictionary<string,object> { ["deviceId"] = device, ["observedAt"] = now.ToUnixTimeMilliseconds(),
            ["foreground"] = owner.IsMainForeground, ["active"] = UserActive() };
        if (owner.IsMainForeground && contextRevision == revision) {
            if (conversation != null) presence["conversationId"] = conversation;
            if (task != null) presence["taskId"] = task;
        }
        try { await runtime.Request("/windows-host/outputs/presence", revision, presence, token); }
        catch (HttpRequestException ex) when (ex.StatusCode == System.Net.HttpStatusCode.ServiceUnavailable) {
            // Older runtimes have no output service.
        }
        token.ThrowIfCancellationRequested();
        nextPresence = now.AddSeconds(15);
    }

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    private struct LastInput { public uint Size, Tick; }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInput info);
    private static bool UserActive() {
        var info = new LastInput { Size = 8 };
        return GetLastInputInfo(ref info) && unchecked((uint)Environment.TickCount - info.Tick) < 60_000;
    }

    internal PetOutputs.Target? PrepareToast(string expected, JsonElement item)
    {
        if (expected != revision || !ToastEnabled || !item.GetProperty("systemNotification").GetBoolean()) return null;
        ToastNotifier notifier;
        try {
            notifier = ToastNotificationManager.CreateToastNotifier();
            if (notifier.Setting != NotificationSetting.Enabled) return null;
        } catch (System.Runtime.InteropServices.COMException) {
            Console.Error.WriteLine("toast_unavailable");
            return null;
        }
        return new("desktop_notification", (current, _) => {
            if (revision != expected || owner.PetVisible || owner.IsMainForeground || owner.PetReading ||
                owner.Pets?.IsMuted != false || owner.Pets.IsResultRead(current) || !ToastEnabled ||
                notifier.Setting != NotificationSetting.Enabled) return false;
            var id = current.GetProperty("outputRequestId").GetString()!;
            var xml = new global::Windows.Data.Xml.Dom.XmlDocument();
            xml.LoadXml($"<toast activationType='protocol' launch='{WindowsLink.Scheme}://chat'><visual><binding template='ToastGeneric'><text>hi harness</text><text/></binding></visual></toast>");
            xml.GetElementsByTagName("text")[1].InnerText = runtime.Text("pet.result");
            notifier.Show(new ToastNotification(xml) { Tag = id[..16], Group = toastGroup, ExpirationTime = DateTimeOffset.Now.AddMinutes(2) });
            return true;
        });
    }

    private async Task SyncCapture(CancellationToken token)
    {
        var catalog = await runtime.Request("/hh-api/v1/connections/catalog", revision, null, token);
        token.ThrowIfCancellationRequested();
        bool enabled = IsConnected(catalog);
        if (!enabled || Listener.GetAccessStatus() != UserNotificationListenerAccessStatus.Allowed)
        {
            Unsubscribe();
            connected = false;
            Phase = enabled ? "permission" : "offline";
            since = DateTimeOffset.UtcNow;
            if (ledger.Pending.Count != 0) { ledger.Pending.Clear(); Save(); }
        }
        else
        {
            if (!connected) { since = DateTimeOffset.UtcNow; connected = true; }
            Phase = "ready";
            if (ledger.Apps.Count > 0)
            {
                if (!subscribed) { Listener.NotificationChanged += Changed; subscribed = true; }
                await Capture(token);
            }
            else Unsubscribe();
        }
    }

    private async Task Capture(CancellationToken token)
    {
        var all = await Listener.GetNotificationsAsync(NotificationKinds.Toast);
        token.ThrowIfCancellationRequested();
        if (Listener.GetAccessStatus() != UserNotificationListenerAccessStatus.Allowed) return;
        var visible = new HashSet<string>();
        bool dirty = false;
        foreach (var item in all.OrderBy(n => n.CreationTime))
        {
            try
            {
                string app = item.AppInfo.AppUserModelId;
                if (IsSelf(app) || !ledger.Apps.TryGetValue(app, out var source) ||
                    item.CreationTime < since || item.CreationTime < source.Since) continue;
                var lines = item.Notification.Visual.GetBinding(KnownNotificationBindings.ToastGeneric)?.GetTextElements();
                if (lines == null || lines.Count == 0) continue;
                string title = Limit(lines[0].Text, 4096);
                string body = Limit(string.Join("\n", lines.Skip(1).Select(l => l.Text)), 8192);
                var date = item.CreationTime.UtcDateTime.ToString("O");
                var id = Hash(new object[] { device, app, item.Id, date, title, body });
                visible.Add(id);
                if (ledger.Seen.Contains(id) || ledger.Pending.ContainsKey(id) || ledger.Pending.Count >= 256) continue;
                ledger.Pending[id] = new(id, app, source.Name, date, title, "", body);
                dirty = true;
            }
            catch (System.Runtime.InteropServices.COMException) { /* A dismissed toast can disappear during enumeration. */ }
        }
        dirty |= ledger.Seen.RemoveWhere(k => !visible.Contains(k)) > 0;
        if (dirty || ledger.Pending.Count != 0) Save();
        foreach (var item in ledger.Pending.Values.ToArray())
        {
            token.ThrowIfCancellationRequested();
            if (Listener.GetAccessStatus() != UserNotificationListenerAccessStatus.Allowed) break;
            var receipt = await runtime.Request("/windows-host/notifications", revision,
                new { deviceId = device, items = new[] { item } }, token);
            token.ThrowIfCancellationRequested();
            if (receipt.ValueKind != JsonValueKind.Array || receipt.GetArrayLength() != 1 ||
                receipt[0].GetProperty("status").GetString() is not ("persisted" or "duplicate") ||
                string.IsNullOrEmpty(receipt[0].GetProperty("eventId").GetString())) throw new InvalidDataException();
            ledger.Pending.Remove(item.id);
            ledger.Seen.Add(item.id);
            Save();
        }
    }
    private static bool IsSelf(string app) => string.IsNullOrEmpty(app) ||
        app.StartsWith(Package.Current.Id.FamilyName + "!", StringComparison.OrdinalIgnoreCase);
    private static string Limit(string? text, int max) => text == null ? "" : text[..Math.Min(text.Length, max)];

    private async Task RequireConnection(string expected, CancellationToken token)
    {
        if (revision == null || expected != revision) throw new InvalidOperationException("identity_changed");
        var catalog = await runtime.Request("/hh-api/v1/connections/catalog", revision, null, token);
        token.ThrowIfCancellationRequested();
        if (!IsConnected(catalog)) throw new InvalidOperationException("not_connected");
    }

    private async Task AddVisibleSources(WindowsNotificationAppCatalog apps, CancellationToken token)
    {
        try
        {
            var visible = await Listener.GetNotificationsAsync(NotificationKinds.Toast);
            token.ThrowIfCancellationRequested();
            foreach (var toast in visible)
            {
                try
                {
                    var app = toast.AppInfo;
                    apps.Add(app.AppUserModelId, app.DisplayInfo.DisplayName);
                }
                catch (System.Runtime.InteropServices.COMException) { /* Toast dismissed during enumeration. */ }
            }
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or UnauthorizedAccessException)
        {
            // A revoked permission or unavailable notification center must not hide installed apps.
            Console.Error.WriteLine("notification_sources_unavailable");
        }
    }

    internal async Task Configure(Window owner, string expected, bool dark)
    {
        if (configuring) return;
        configuring = true;
        var token = epoch.Token;
        try
        {
            await serial.WaitAsync(token);
            try
            {
                await Bind(token);
                await RequireConnection(expected, token);
            }
            finally { serial.Release(); }

            // Keep capture and attention running while the user searches the list.
            var apps = await WindowsNotificationAppCatalog.LoadAsync(Package.Current.Id.FamilyName, token);
            token.ThrowIfCancellationRequested();
            var allowed = Listener.GetAccessStatus() == UserNotificationListenerAccessStatus.Allowed;
            if (allowed) await AddVisibleSources(apps, token);
            token.ThrowIfCancellationRequested();
            foreach (var (id, source) in ledger.Apps) apps.Add(id, source.Name);
            var selection = WindowsNotificationPicker.Choose(owner, runtime.Text, apps,
                ledger.Apps.Keys.ToHashSet(), allowed, dark, token);
            if (selection == null) return;
            token.ThrowIfCancellationRequested();

            var access = Listener.GetAccessStatus();
            if (selection.Length > 0 && !allowed && access != UserNotificationListenerAccessStatus.Allowed)
                access = await Listener.RequestAccessAsync();
            var now = DateTimeOffset.UtcNow;
            await serial.WaitAsync(token);
            try
            {
                await RequireConnection(expected, token);
                var sources = selection.ToDictionary(app => app.Id, app => new Source(app.Name,
                    ledger.Apps.TryGetValue(app.Id, out var previous) ? previous.Since : now));
                var pending = ledger.Pending.Where(p => sources.ContainsKey(p.Value.appId)).ToDictionary();
                Save(ledger with { Apps = sources, Pending = pending });
                // A toast arriving between Save and the next catalog refresh belongs to this interval.
                if (access == UserNotificationListenerAccessStatus.Allowed && !connected)
                {
                    since = now;
                    connected = true;
                }
                Phase = access == UserNotificationListenerAccessStatus.Allowed ? "ready" : "permission";
            }
            finally { serial.Release(); }
            if (access == UserNotificationListenerAccessStatus.Denied && selection.Length > 0)
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("ms-settings:privacy-notifications") { UseShellExecute = true })?.Dispose();
        }
        finally { configuring = false; }
        Tick();
    }
    public void Dispose()
    {
        disposed = true;
        timer.Stop();
        runtime.ScopeChanged -= Reset;
        ResetScope(false);
        epoch.Dispose();
    }
}
