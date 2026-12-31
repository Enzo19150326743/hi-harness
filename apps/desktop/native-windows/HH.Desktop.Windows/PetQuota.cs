using System.Text.Json.Serialization;

namespace HH.Desktop.Windows;

internal sealed record PetQuota(string ProfileId, string Kind, PetQuotaLimit[] Limits)
{
    public string Runtime => Kind switch {
        "codex" => "Codex", "claude-code" => "Claude Code", "openclaw" => "OpenClaw",
        "opencode" => "OpenCode", "antigravity" => "Antigravity", "gemini" => "Gemini",
        "dsh" => "DeepSeek Harness", "workbuddy" => "WorkBuddy", "pi" => "Pi", "qwen-code" => "Qwen Code", "trae" => "TRAE CLI", "kimi" => "Kimi Code CLI", _ => Kind
    };
}

internal sealed record PetQuotaLimit([property: JsonRequired] double RemainingPercent, string? Name, int? WindowMinutes, long? ResetsAt)
{
    public string Title(bool en)
    {
        string? period = WindowMinutes switch {
            10080 => en ? "Weekly" : "每周",
            1440 => en ? "Daily" : "每日",
            300 => en ? "Session" : "当前时段",
            int m when m % 60 == 0 => en ? $"{m / 60}h" : $"{m / 60} 小时",
            int m => en ? $"{m}m" : $"{m} 分钟",
            _ => null
        };
        if (Name != null) return period == null ? Name : $"{Name} · {period}";
        return period ?? (en ? "Session" : "当前时段");
    }

    public string? Countdown(bool en, long now)
    {
        if (ResetsAt is not long reset) return null;
        if (reset <= now) return en ? "Refresh to check" : "等待刷新";
        var minutes = (reset - now + 59) / 60;
        var days = minutes / 1440;
        var hours = minutes / 60 % 24;
        string duration = days > 0 ? (en ? $"{days}d {hours}h" : $"{days} 天 {hours} 小时")
            : hours > 0 ? (en ? $"{hours}h {minutes % 60}m" : $"{hours} 小时 {minutes % 60} 分钟")
            : (en ? $"{minutes}m" : $"{minutes} 分钟");
        return en ? $"Resets in {duration}" : $"{duration}后重置";
    }
}
