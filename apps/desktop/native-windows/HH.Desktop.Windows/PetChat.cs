using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace HH.Desktop.Windows;

internal enum PetSendError { NotSent, Rejected, Unconfirmed }

// A retry after a missing receipt must use the same client message ID.
internal sealed class PetChat
{
    private readonly Dictionary<string, string> unconfirmed = new();
    internal string Draft { get; private set; } = "";
    internal bool Sending { get; private set; }
    internal PetSendError? Error { get; private set; }
    internal event Action? Changed;

    internal void Edit(string text)
    {
        if (Sending || Draft == text) return;
        Draft = text;
        Error = null;
        Changed?.Invoke();
    }

    // A message ID alone does not confirm delivery to an active run.
    private static bool Confirmed(JsonElement receipt)
    {
        if (string.IsNullOrWhiteSpace(receipt.GetProperty("messageId").GetString())) return false;
        return !receipt.TryGetProperty("steering", out var steering) ||
            (steering.ValueKind == JsonValueKind.Object && steering.TryGetProperty("receipt", out var delivery) &&
             delivery.ValueKind == JsonValueKind.Object && delivery.TryGetProperty("status", out var status) &&
             status.ValueKind == JsonValueKind.String && status.GetString() == "accepted");
    }

    internal async Task<bool> Send(CancellationToken scope,
        Func<string, CancellationToken, object?, Task<JsonElement>> request)
    {
        var text = Draft.Trim();
        if (Sending || text.Length == 0 || scope.IsCancellationRequested) return false;
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
        unconfirmed.TryGetValue(key, out var retryId);
        string? submittedId = null;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(scope);
        timeout.CancelAfter(TimeSpan.FromSeconds(25));
        Sending = true;
        Error = null;
        Changed?.Invoke();
        try {
            const string path = "/hh-api/v1/chat/conversations/";
            var main = await request(path + "main", timeout.Token, null);
            timeout.Token.ThrowIfCancellationRequested();
            var id = main.GetProperty("conversationId").GetString();
            if (string.IsNullOrEmpty(id) || !id.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-')) return false;
            submittedId = retryId ?? Guid.NewGuid().ToString("N");
            var receipt = await request(path + id + "/messages?response=receipt", timeout.Token,
                new { text, clientMessageId = submittedId });
            timeout.Token.ThrowIfCancellationRequested();
            if (!Confirmed(receipt)) return false;
            Draft = "";
            unconfirmed.Remove(key);
            return true;
        } catch (HttpRequestException error) when (submittedId != null && error.StatusCode is
            System.Net.HttpStatusCode.BadRequest or System.Net.HttpStatusCode.Forbidden
            or System.Net.HttpStatusCode.RequestEntityTooLarge) {
            // Neither a rejected retry nor a rejected edit settles an earlier POST.
            if (retryId == null) Error = PetSendError.Rejected;
            return false;
        } catch (Exception error) when (error is HttpRequestException or OperationCanceledException or IOException
            or JsonException or InvalidOperationException or KeyNotFoundException or InvalidDataException) {
            return false;
        } finally {
            Sending = false;
            if (Draft.Length != 0 && !scope.IsCancellationRequested && Error == null) {
                if (submittedId != null) unconfirmed[key] = submittedId;
                Error = submittedId != null || retryId != null ? PetSendError.Unconfirmed : PetSendError.NotSent;
            }
            Changed?.Invoke();
        }
    }
}
