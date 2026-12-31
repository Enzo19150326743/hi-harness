package com.hiharness.dictation

// JS owns sealed segments. Android partial results replace just the active sentence.
internal class DictationTake {
  var partial = ""
    private set
  var hasSegments = false
    private set
  var finishing = false
    private set

  fun finish() {
    finishing = true
  }

  fun update(text: String): Boolean {
    val next = text.trim()
    if (next.isEmpty() || next == partial) return false
    partial = next
    return true
  }

  fun result(text: String): Pair<String, String> {
    update(text)
    val latest = partial
    if (finishing && (hasSegments || latest.isNotEmpty())) return "final" to latest
    if (latest.isEmpty()) return "error" to "noSpeech"
    hasSegments = true
    partial = ""
    return "segment" to latest
  }
}

// Recognizers report relative dB levels, not PCM dBFS. Silence and missing
// samples never advance the display with a synthesized signal.
internal fun normalizedLevel(db: Float): Float =
  if (db.isFinite()) (db / 10f).coerceIn(0f, 1f) else 0f
