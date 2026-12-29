using System;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media.Imaging;
using Windows.Storage;
using Windows.System;

namespace HH.Desktop.Windows;

internal static class WindowsChatFiles
{
    internal static async Task<string> DocumentPath(InstalledRuntime runtime, JsonElement args, Func<bool> current)
    {
        var path = args.GetProperty("path").GetString();
        var identity = args.GetProperty("identity").GetString();
        if (path is not { Length: > 0 and <= 8192 })
            throw new InvalidDataException();
        var attachment = args.TryGetProperty("attachmentId", out _);
        var target = await Target(runtime, args, path, identity, !attachment);
        await runtime.RequireIdentity(identity, default);
        if (!current()) throw new OperationCanceledException();
        if (attachment) return target.GetString() ?? throw new InvalidDataException();
        if (target.TryGetProperty("external", out _) || target.GetProperty("directory").GetBoolean() ||
            target.GetProperty("size").GetInt64() > 20 * 1024 * 1024) throw new InvalidDataException();
        return target.GetProperty("path").GetString() ?? throw new InvalidDataException();
    }

    internal static async Task<string?> Act(InstalledRuntime runtime, string input, Func<bool> current, Window owner)
    {
        using var json = JsonDocument.Parse(input);
        var args = json.RootElement;
        var identity = args.GetProperty("identity").GetString();
        var method = args.GetProperty("method").GetString();
        if (method == "copyImage") {
            await runtime.RequireIdentity(identity, default);
            if (!current()) throw new OperationCanceledException();
            var encoded = args.GetProperty("base64");
            const int limit = 20 * 1024 * 1024;
            if (encoded.GetString() is not { Length: > 0 and <= limit * 4 / 3 + 4 } ||
                args.GetProperty("mimeType").GetString() is not ("image/png" or "image/jpeg" or "image/gif" or "image/webp"))
                throw new InvalidDataException();
            using var stream = new MemoryStream(encoded.GetBytesFromBase64());
            if (stream.Length > limit) throw new InvalidDataException();
            var bitmap = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            Clipboard.SetImage(bitmap);
            return null;
        }
        var path = args.GetProperty("path").GetString();
        if (path is not { Length: > 0 and <= 8192 } || method is not
            ("openLocalFile" or "revealLocalFile" or "inspectChatFile"))
            throw new InvalidDataException();
        var scoped = args.TryGetProperty("conversationId", out _) && method != "openLocalFile";
        if (!scoped && method == "inspectChatFile") throw new InvalidDataException();
        var response = await Target(runtime, args, path, identity, scoped);
        string value;
        if (scoped) {
            await runtime.RequireIdentity(identity, default);
            if (!current()) throw new OperationCanceledException();
            var external = response.TryGetProperty("external", out var flag) && flag.GetBoolean();
            var directory = !external && response.GetProperty("directory").GetBoolean();
            if (method == "inspectChatFile")
                return external || directory || response.GetProperty("size").GetInt64() > args.GetProperty("maxBytes").GetInt32()
                    ? "reveal" : "preview";
            if (external) {
                var zh = runtime.Language == "zh-CN";
                if (!Path.IsPathFullyQualified(path) || !char.IsAsciiLetter(path[0]) || path[1] != ':' ||
                    path[2..].Contains(':')) throw new InvalidDataException();
                value = Path.GetFullPath(path);
                var question = zh ? "在文件资源管理器中查看工作目录外的路径？" : "Show a path outside the working folder in File Explorer?";
                if (MessageBox.Show(owner, question + "\n\n" + value, "hi harness", MessageBoxButton.YesNo,
                    MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return null;
                await runtime.RequireIdentity(identity, default);
                if (!current()) throw new OperationCanceledException();
                directory = Directory.Exists(value);
            } else value = response.GetProperty("path").GetString() ?? throw new InvalidDataException();
            if (directory) {
                var selected = await StorageFolder.GetFolderFromPathAsync(value);
                await runtime.RequireIdentity(identity, default);
                if (!current()) throw new OperationCanceledException();
                if (!await Launcher.LaunchFolderAsync(selected)) throw new IOException();
                return null;
            }
        } else value = response.GetString() ?? throw new InvalidDataException();
        var file = await StorageFile.GetFileFromPathAsync(value);
        var folder = method == "revealLocalFile" ? await file.GetParentAsync() : null;
        await runtime.RequireIdentity(identity, default);
        if (!current()) throw new OperationCanceledException();
        if (method == "revealLocalFile") {
            var options = new FolderLauncherOptions();
            options.ItemsToSelect.Add(file);
            if (folder == null || !await Launcher.LaunchFolderAsync(folder, options)) throw new IOException();
        } else if (!await Launcher.LaunchFileAsync(file)) throw new IOException();
        return null;
    }

    private static async Task<JsonElement> Target(InstalledRuntime runtime, JsonElement args, string path, string? identity, bool scoped)
    {
        var query = "?path=" + Uri.EscapeDataString(path);
        if (args.TryGetProperty("attachmentId", out var attachment)) {
            if (args.TryGetProperty("conversationId", out _)) throw new InvalidDataException();
            query += "&attachmentId=" + Uri.EscapeDataString(attachment.GetString()!);
        } else if (args.TryGetProperty("conversationId", out var conv)) {
            query += "&conversationId=" + Uri.EscapeDataString(conv.GetString()!);
            var key = args.TryGetProperty("messageId", out _) ? "messageId" :
                args.TryGetProperty("runId", out _) ? "runId" : "artifactId";
            query += "&" + key + "=" + Uri.EscapeDataString(args.GetProperty(key).GetString()!);
        }
        if (scoped) query += "&action=chatTarget";
        return await runtime.Request("/windows-host/file" + query, identity, null, default);
    }
}
