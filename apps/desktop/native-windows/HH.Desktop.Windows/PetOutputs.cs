using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace HH.Desktop.Windows;

// Installed and development hosts use the same snapshot boundary and delivery protocol.
internal sealed class PetOutputs
{
    internal sealed record Target(string Channel, Func<JsonElement, string?, bool> Present);

    private readonly record struct Output(string Id, string Key, int Offer);
    private static IEnumerable<JsonElement> Managed(JsonElement snapshot) =>
        snapshot.GetProperty("items").EnumerateArray().Where(item => item.TryGetProperty("outputRequestId", out _));

    private static Output Identity(JsonElement item) =>
        new(item.GetProperty("outputRequestId").GetString()!, item.GetProperty("key").GetString()!,
            item.TryGetProperty("outputOffer", out var offer) ? offer.GetInt32() : 0);

    private static bool Offered(JsonElement item, string channel) =>
        item.TryGetProperty("outputChannels", out var channels) &&
        channels.EnumerateArray().Any(c => c.GetString() == channel);

    // Ordinary claim/receipt updates keep the same offer. Only the server can
    // issue a replacement after deferral, even when sync skips the silent frame.
    private readonly HashSet<Output> evaluated = new();
    private readonly OrderedDictionary<Output, string> pending = new();
    private readonly Dictionary<Output, JsonElement> live = new();
    private bool delivering;
    private int interval;
    private int toastInterval;

    // A tray preference change must not cancel bubble work or discard unread items.
    internal void InterruptToasts()
    {
        toastInterval++;
        foreach (var (output, channel) in pending.ToArray())
            if (channel == "desktop_notification") pending.Remove(output);
    }

    // Stop queued work and settle outstanding claims even if the window becomes eligible again.
    internal void Interrupt()
    {
        pending.Clear();
        live.Clear();
        interval++;
    }

    internal async Task Deliver(JsonElement snapshot, bool notify, Func<JsonElement, Target?> select,
        Func<string, object, CancellationToken, Task<JsonElement>> post, CancellationToken token,
        bool notifyToasts = true)
    {
        var present = new HashSet<Output>();
        live.Clear();
        foreach (var item in Managed(snapshot)) {
            var output = Identity(item);
            if (!present.Add(output)) continue;
            if (PetSnapshot.IsResultRead(item)) {
                evaluated.Add(output);
                continue;
            }
            live[output] = item;
            if (evaluated.Contains(output) || !item.TryGetProperty("outputChannels", out var channels) ||
                channels.GetArrayLength() == 0) continue;
            // Startup, reconnect and muted snapshots consume available offers silently.
            if (!notify) {
                evaluated.Add(output);
                continue;
            }
            var target = select(item);
            // An unavailable system notification is a silent decision. A bubble-only
            // offer can still be evaluated when the hidden pet becomes visible.
            if (target == null || (!notifyToasts && target.Channel == "desktop_notification")) {
                if (Offered(item, "desktop_notification")) evaluated.Add(output);
                continue;
            }
            if (!Offered(item, target.Channel)) continue;
            evaluated.Add(output);
            pending[output] = target.Channel;
        }
        evaluated.IntersectWith(present);
        if (!notify) {
            Interrupt();
            return;
        }
        foreach (var output in pending.Keys.ToArray())
            if (!live.TryGetValue(output, out var item) || !Offered(item, pending[output])) pending.Remove(output);
        if (delivering) return;
        delivering = true;
        try {
            while (pending.Count > 0) {
                token.ThrowIfCancellationRequested();
                var (output, channel) = pending.First();
                pending.Remove(output);
                if (select(live[output]) is not { } target || target.Channel != channel) continue;
                try {
                    await DeliverOne(output, target, post, token);
                } catch (Exception error) when (!token.IsCancellationRequested && error is
                    HttpRequestException or IOException or OperationCanceledException or JsonException or InvalidDataException) {
                    // An unanswered claim or receipt may already have committed. Never replay it locally.
                    Console.Error.WriteLine("pet_output: " + error.GetType().Name);
                }
            }
        }
        finally { delivering = false; }
    }

    private async Task DeliverOne(Output output, Target target,
        Func<string, object, CancellationToken, Task<JsonElement>> post, CancellationToken token)
    {
        var current = interval;
        var currentToast = toastInterval;
        var route = "/windows-host/outputs/" + output.Id;
        using var claimTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        claimTimeout.CancelAfter(TimeSpan.FromSeconds(30));
        var claim = await post(route + "/claim", new { channelId = target.Channel }, claimTimeout.Token);
        token.ThrowIfCancellationRequested();
        if (claim.ValueKind != JsonValueKind.Object || !claim.TryGetProperty("deliveryId", out var delivery) ||
            PetJson.ReadString(delivery) is not { Length: > 0 } deliveryId) return;
        // Missing previews use the snapshot. A malformed preview must not expose stale text.
        var hasPreview = claim.TryGetProperty("preview", out var text);
        var preview = hasPreview ? PetJson.ReadString(text) : null;
        string state;
        try {
            state = current == interval && (target.Channel != "desktop_notification" || currentToast == toastInterval) &&
                (!hasPreview || preview != null) &&
                live.TryGetValue(output, out var item) && target.Present(item, preview)
                ? "accepted" : "failed";
        } catch (Exception ex) {
            Console.Error.WriteLine("output_present: " + ex.GetType().Name);
            state = "unknown_outcome";
        }
        token.ThrowIfCancellationRequested();
        using var receiptTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        receiptTimeout.CancelAfter(TimeSpan.FromSeconds(8));
        await post(route + "/receipt", new { deliveryId, state }, receiptTimeout.Token);
    }
}
