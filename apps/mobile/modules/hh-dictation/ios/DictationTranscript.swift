import Foundation

/// One recognition request can yield several utterances, even without isFinal.
/// Only the active hypothesis may be revised. The caller owns sealed text.
struct DictationTranscript {
  private(set) var latest = ""
  private var sealed = ""
  private var start: TimeInterval?
  private var end: TimeInterval?

  private func key(_ text: String) -> String {
    text.filter { !$0.isPunctuation && !$0.isWhitespace }.lowercased()
  }

  /// Speech can replace a whole spoken number while still adding digits.
  /// Compare the entire active prefix, never use folded lengths to split text.
  private func reformatsNumber(_ next: String) -> Bool {
    guard next.contains(where: { $0.isASCII && $0.isNumber }) else { return false }
    let spoken = SpokenNumbers.fold(latest)
    guard spoken != latest else { return false }
    return key(SpokenNumbers.fold(next)).hasPrefix(key(spoken))
  }

  /// Speech can revise a couple of leading characters or the first English
  /// word while adding more speech at the end of the same hypothesis.
  private func revisesOpening(
    _ next: String, previous: String, incoming: String, windowMoved: Bool
  ) -> Bool {
    func tails(_ text: String, _ key: String) -> [Substring] {
      var result = [key[...], key.dropFirst(), key.dropFirst(2)]
      let word = text.drop { $0.isPunctuation || $0.isWhitespace }
        .prefix { $0.isASCII && $0.isLetter }
      if word.count > 2 { result.append(key.dropFirst(word.count)) }
      return result
    }

    // Match the entire retained tail. Short fragments like "it" or a single
    // Chinese character are too weak to discard an established hypothesis.
    let minimum = previous.allSatisfy(\.isASCII)
      ? max(4, (previous.count + 1) / 2)
      : max(2, previous.count / 2 + 1)
    let retained = tails(latest, previous).filter { $0.count >= minimum }
    // Preserve words that scrolled out of a moving recognition window.
    if windowMoved && retained.contains(where: { incoming.starts(with: $0) }) { return false }
    let candidates = tails(next, incoming)
    return retained.contains { tail in candidates.contains { $0.starts(with: tail) } }
  }

  /// Ignore punctuation changes when matching previously emitted words, but
  /// keep the recognizer's original casing and punctuation in the result.
  private func split(_ text: String, after count: Int) -> (prefix: String, tail: String) {
    var remaining = count
    let tail = text.drop { character in
      if character.isWhitespace || character.isPunctuation { return true }
      guard remaining > 0 else { return false }
      remaining -= 1
      return true
    }
    return (String(text[..<tail.startIndex]).trimmingCharacters(in: .whitespaces), String(tail))
  }

  /// Returns the part to emit as a segment *before* publishing the new latest.
  mutating func update(_ text: String, start first: TimeInterval?, end last: TimeInterval?) -> String? {
    var next = text.trimmingCharacters(in: .whitespacesAndNewlines)
    var incoming = key(next)
    guard !incoming.isEmpty else { return nil }
    let previous = key(latest)
    // Speech may replace provisional 0...0.011s word offsets with real
    // timestamps for the *same* sentence. Only trust a plausible old span.
    let advanced = if let start, let end, let first {
      end - start >= max(0.2, Double(previous.count) * 0.025) && first >= end - 0.08
    } else { false }

    // Some final callbacks replay the whole request after a partial reset.
    if !advanced && !sealed.isEmpty && incoming.hasPrefix(sealed) {
      next = split(next, after: sealed.count).tail
      incoming = key(next)
      guard !incoming.isEmpty else { return nil }
    }

    var segment: String?
    if !previous.isEmpty && !advanced && incoming != previous && previous.hasPrefix(incoming) {
      // Ignore large retractions, including a short final. A timed correction
      // can still trim a stray syllable from the active sentence.
      guard incoming.count >= 4, previous.count - incoming.count <= 2,
            let end, let last, last > end + 0.25 else { return nil }
    }
    if !previous.isEmpty && (advanced || !incoming.hasPrefix(previous)) {
      let rewound = (last.map { $0 + 0.35 < (end ?? 0) } ?? false)
        || (first.map { $0 + 0.25 < (start ?? 0) } ?? false)
      let windowMoved = if let start, let end, let first, let last {
        first > start + 0.25 && first < end && last > end
      } else { false }
      let common = previous.commonPrefix(with: incoming).count
      let lostPrefix = common == 0 || (common == 1 && previous.count >= 3)
      let shortened = incoming.count * 2 < previous.count
      let established = previous.count >= 4 || (previous.count >= 2 && previous.contains { !$0.isASCII })
      // Timestamps can be zero for partial results. Fall back to the text,
      // while allowing ordinary corrections to the last word or punctuation.
      let possibleReset = rewound || (established && (lostPrefix || shortened))
      if advanced || (possibleReset && !reformatsNumber(next) && !revisesOpening(
        next, previous: previous, incoming: incoming, windowMoved: windowMoved
      )) {
        if !advanced && previous.hasSuffix(incoming) { return nil }
        var fixed = latest
        if !advanced {
          // A sliding recognition window may repeat the end of the old one.
          for length in stride(from: min(48, previous.count, incoming.count), through: 2, by: -1)
          where previous.suffix(length) == incoming.prefix(length) {
            fixed = split(latest, after: previous.count - length).prefix
            break
          }
        }
        segment = fixed
        sealed += key(fixed)
      }
    }
    latest = next
    start = first
    end = last
    return segment
  }
}

private enum SpokenNumbers {
  private static let digits = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  ]
  private static let numbers: NSRegularExpression = {
    let units = "ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen"
      + "|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million"
    let word = "(?:\(digits.joined(separator: "|"))|\(units))"
    return try! NSRegularExpression(
      pattern: #"[零〇幺一二两三四五六七八九十百千万亿]+|\b\#(word)(?:[ -](?:and )?\#(word))*\b"#,
      options: .caseInsensitive)
  }()

  private static func formatter(_ locale: String) -> NumberFormatter {
    let formatter = NumberFormatter()
    formatter.locale = Locale(identifier: locale)
    formatter.numberStyle = .spellOut
    return formatter
  }

  private static let chinese = formatter("zh_CN")
  private static let english = formatter("en_US")

  // Spell-out parsers can interpret "five three" as 503. Read sequences of
  // individual digits literally, including leading and trailing zeroes.
  private static func value(_ text: String) -> String? {
    if text.first?.isASCII == true {
      let words = text.lowercased().split { $0 == " " || $0 == "-" }
      let values = words.compactMap { digits.firstIndex(of: String($0)) }
      if values.count == words.count { return values.map(String.init).joined() }
      return english.number(from: text.lowercased())?.stringValue
    }
    let values = text.compactMap(\.wholeNumberValue)
    if values.count == text.count && values.allSatisfy({ $0 < 10 }) {
      return values.map(String.init).joined()
    }
    return chinese.number(from: text)?.stringValue
  }

  static func fold(_ text: String) -> String {
    let result = NSMutableString(string: text)
    let range = NSRange(location: 0, length: result.length)
    for match in numbers.matches(in: text, range: range).reversed() {
      if let number = value(result.substring(with: match.range)) {
        result.replaceCharacters(in: match.range, with: number)
      }
    }
    // Keep the first decimal point significant when key() drops punctuation.
    // "一点三零" can become "1.3.0", but must not match "130".
    return (result as String)
      .replacingOccurrences(
        of: #"(?<=[0-9]) point\b"#, with: "点", options: [.regularExpression, .caseInsensitive])
      .replacingOccurrences(of: #"([0-9]+)\.([0-9.]+)"#, with: "$1点$2", options: .regularExpression)
  }
}
