using System;
using System.Text.Json;
using HH.Desktop.Windows;

static void Check(bool condition)
{
    if (!condition) throw new Exception("Unexpected pet quota behavior");
}

const string payload = """
[
  { "profileId": "local", "kind": "codex", "limits": [
    { "windowMinutes": 10080, "remainingPercent": 0, "resetsAt": 1893456000 },
    { "name": "Fast model", "remainingPercent": 100 }
  ] },
  { "profileId": "other", "kind": "claude-code", "limits": [] }
]
""";
var profiles = JsonSerializer.Deserialize<PetQuota[]>(payload, JsonSerializerOptions.Web)!;
Check(profiles[0].Runtime == "Codex" && profiles[1].Runtime == "Claude Code");
Check(profiles[1].Limits.Length == 0);
var weekly = profiles[0].Limits[0];
Check(weekly.RemainingPercent == 0 && weekly.Title(true) == "Weekly" && weekly.Title(false) == "每周");
Check(weekly.Countdown(true, 1893451200) == "Resets in 1h 20m");
Check(weekly.Countdown(false, 1893451200) == "1 小时 20 分钟后重置");
Check(weekly.Countdown(true, 1893456000) == "Refresh to check");
var model = profiles[0].Limits[1];
Check(model.RemainingPercent == 100 && model.Title(true) == "Fast model" && model.Countdown(true, 0) == null);
try {
    JsonSerializer.Deserialize<PetQuotaLimit>("{}", JsonSerializerOptions.Web);
    throw new Exception("Missing quota must not default to 0%");
} catch (JsonException) { }
