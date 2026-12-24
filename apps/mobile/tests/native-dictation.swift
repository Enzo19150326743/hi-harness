import Foundation

@main
struct NativeDictationTests {
  static func main() {
    // Each callback belongs to the same Speech request until rotate().
    var task = DictationTranscript()
    var committed = ""
    func receive(_ text: String, _ start: Double? = nil, _ end: Double? = nil) -> String {
      if let segment = task.update(text, start: start, end: end) { committed += segment }
      return committed + task.latest
    }

    // Inserting and then removing the same leading character must not seal
    // either partial before the final result arrives.
    let finalText = "我分析一下，如果明天要发完一点3.0话还剩下多少工作量？"
    precondition(receive("我分析一下") == "我分析一下")
    precondition(receive("帮我分析一下，如果明") == "帮我分析一下，如果明")
    precondition(receive(finalText) == finalText)
    precondition(committed.isEmpty)

    // On-device Speech can format the number before the final timestamps arrive.
    var digits = DictationTranscript()
    for (text, end) in [("五", 0.011), ("五三", 0.022), ("530", 0.033), ("530", 0.75)] {
      precondition(digits.update(text, start: 0, end: end) == nil)
      precondition(digits.latest == text)
    }

    // Reformatting can extend the number, change its length, or affect several
    // numbers at once. The display always uses Speech's original formatting.
    for (spoken, formatted) in [
      ("五三", "530"), ("五三零", "530"), ("五百三十", "530"), ("一二", "123"),
      ("一点", "1.30"), ("一点三", "1.3"), ("一点三零", "1.3.0"),
      ("合并五三", "合并530"), ("发完一点三零", "发完1.3.0"),
      ("看看五三零和五三三", "看看530和533。"),
      ("Five", "53"), ("Five", "500"), ("five three", "530"), ("five three zero", "530"),
      ("five hundred thirty", "530"), ("one point three", "1.3"),
    ] {
      for (start, end, first, last) in [
        (nil, nil, nil, nil), (0, 0.62, 0.08, 1.2), (4, 6, 0, 0.04),
      ] as [(Double?, Double?, Double?, Double?)] {
        var revision = DictationTranscript()
        precondition(revision.update(spoken, start: start, end: end) == nil)
        precondition(revision.update(formatted, start: first, end: last) == nil, spoken)
        precondition(revision.latest == formatted)
      }
    }

    // A new utterance may start with the same digits. Neither an unrelated
    // number nor matching timestamps alone justify dropping the old words.
    for (before, after) in [
      ("五三", "123"), ("五三", "换个话题"), ("一点三零", "130"), ("Five", "600"),
      ("Fivefold", "5fold"), ("五三等我", "530出发"),
    ] {
      var reset = DictationTranscript()
      precondition(reset.update(before, start: 0, end: 1) == nil)
      precondition(reset.update(after, start: 0, end: 1.2) == before)
      precondition(reset.latest == after)
    }
    var later = DictationTranscript()
    precondition(later.update("五三", start: 0, end: 0.75) == nil)
    precondition(later.update("530", start: 0.88, end: 1.4) == "五三")
    precondition(later.latest == "530")

    // Revised timestamps can move backwards with the revised text.
    for (before, after) in [
      ("分析", "帮我分析一下"),
      ("帮我核对发布时间", "核对发布时间"),
      ("明天见", "今天见。"),
      ("Send the draft", "Please send the draft by noon."),
      ("Please send it.", "Send it."),
      ("“Can you review this?”", "Could you review this, too?"),
    ] {
      var revision = DictationTranscript()
      precondition(revision.update(before, start: 4, end: 6) == nil)
      precondition(revision.update(after, start: 0, end: 0.04) == nil)
      precondition(revision.latest == after)
    }

    // A full-task replay may revise just the active sentence after a real reset.
    precondition(receive("核对发布时间", 0, 0.1) == finalText + "核对发布时间")
    precondition(receive(finalText + "请核对发布时间。") == finalText + "请核对发布时间。")
    precondition(committed == finalText)

    // Retiming both ends of the same partial is not a forward-moving window.
    task = DictationTranscript()
    committed = ""
    precondition(receive("帮我查一下进度", 0, 2.5) == "帮我查一下进度")
    precondition(receive("我查一下进度", 0.4, 1.9) == "我查一下进度")

    // A later utterance can intentionally repeat a phrase. A window that moves
    // into the previous utterance must preserve the words that scrolled out.
    task = DictationTranscript()
    committed = ""
    precondition(receive("Send the draft.", 0, 1.5) == "Send the draft.")
    precondition(receive("Please send the draft.", 1.7, 3) == "Send the draft.Please send the draft.")

    task = DictationTranscript()
    committed = ""
    precondition(receive("请看明天的排期", 0, 2) == "请看明天的排期")
    precondition(receive("明天的排期有冲突", 0.7, 3) == "请看明天的排期有冲突")
    precondition(committed == "请看")

    task = DictationTranscript()
    committed = ""
    precondition(receive("明天上午去图书馆", 0.2, 2.1) == "明天上午去图书馆")
    precondition(receive("明天上午去图书馆。", 0.2, 2.2) == "明天上午去图书馆。")
    precondition(receive("记得", 0, 0.5) == "明天上午去图书馆。记得")
    precondition(receive("记得带书", 0, 1.2) == "明天上午去图书馆。记得带书")
    precondition(receive("明天上午去图书馆。记得带书。", 0.2, 4) == "明天上午去图书馆。记得带书。")
    precondition(receive("", 0, 0) == "明天上午去图书馆。记得带书。")

    // A rotation seals the last hypothesis once and starts a fresh time base.
    committed += task.latest
    task = DictationTranscript()
    precondition(receive("第一段", 0.1, 1.6) == "明天上午去图书馆。记得带书。第一段")
    precondition(receive("第二段", 0, 0.4) == "明天上午去图书馆。记得带书。第一段第二段")
    precondition(receive("再见", 2.1, 3) == "明天上午去图书馆。记得带书。第一段第二段再见")

    task = DictationTranscript()
    committed = ""
    precondition(receive("请记得带上笔记本") == "请记得带上笔记本")
    precondition(receive("请记得") == "请记得带上笔记本")
    precondition(receive("请记得带上笔记本和水杯") == "请记得带上笔记本和水杯")
    precondition(receive("然后") == "请记得带上笔记本和水杯然后")
    precondition(receive("然后我们去吃饭") == "请记得带上笔记本和水杯然后我们去吃饭")
    precondition(receive("去吃饭吧") == "请记得带上笔记本和水杯然后我们去吃饭吧")
    precondition(receive("去吃饭吧。") == "请记得带上笔记本和水杯然后我们去吃饭吧。")

    // A late timing correction for the same sentence must not duplicate it.
    task = DictationTranscript()
    committed = ""
    precondition(receive("请带好水杯和笔记本", 0, 0.088) == "请带好水杯和笔记本")
    precondition(receive("请带好水杯和笔记本", 6.54, 10.26) == "请带好水杯和笔记本")
    precondition(receive("请带好", 0, 0.011) == "请带好水杯和笔记本")
    precondition(receive("请带好雨伞", 0, 0.033) == "请带好水杯和笔记本请带好雨伞")
    precondition(receive("请带好雨伞。", 14.22, 16) == "请带好水杯和笔记本请带好雨伞。")

    task = DictationTranscript()
    committed = ""
    precondition(receive("一起喝咖啡咖", 0, 0.077) == "一起喝咖啡咖")
    precondition(receive("一起喝咖啡", 0, 0.066) == "一起喝咖啡咖")
    precondition(receive("一起喝咖啡", 31.86, 34.53) == "一起喝咖啡")
    precondition(receive("明天开会记得带资料和笔记本") == "一起喝咖啡明天开会记得带资料和笔记本")
    precondition(receive("明天还有") == "一起喝咖啡明天开会记得带资料和笔记本明天还有")

    task = DictationTranscript()
    committed = ""
    precondition(receive("We need too", 0, 1.5) == "We need too")
    precondition(receive("we need two books", 0, 2.5) == "we need two books")
    precondition(receive("We need two books.", 0, 2.5) == "We need two books.")
    precondition(receive("Tomorrow", 3, 4) == "We need two books.Tomorrow")
    precondition(receive("Tomorrow", 3, 4) == "We need two books.Tomorrow")
    precondition(receive("Tomorrow", 5, 6) == "We need two books.TomorrowTomorrow")

    // At 48 kHz each 30 Hz window contains 1600 frames. Split one across
    // two taps, then deliver several windows at once as AVAudioEngine may do.
    var meter = DictationMeter(sampleRate: 48_000)
    func sample(_ value: Float, frames: Int, stride: Int = 1) {
      var pcm = [Float](repeating: 1, count: frames * stride)
      for index in 0..<frames { pcm[index * stride] = value }
      meter.append(pcm, count: frames, stride: stride)
    }
    sample(0, frames: 1024, stride: 2)
    precondition(meter.nextLevel() == nil)
    sample(0, frames: 576, stride: 2)
    precondition(meter.nextLevel() == 0)
    sample(0.02, frames: 1600)
    sample(0.1, frames: 1600)
    sample(1, frames: 1600)
    let quiet = meter.nextLevel()!
    let speech = meter.nextLevel()!
    precondition(quiet > 0 && quiet < speech && speech < 1)
    precondition(meter.nextLevel() == 1 && meter.nextLevel() == nil)

    // Sample rate and tap size must not change the reporting cadence.
    meter = DictationMeter(sampleRate: 44_100)
    var windows = 0
    for _ in 0..<10 {
      sample(0.01, frames: 4410)
      while let level = meter.nextLevel() {
        precondition(abs(level - 16.0 / 46) < 0.001)
        windows += 1
      }
    }
    precondition(windows == 30)
    sample(1, frames: 44_100)
    sample(0, frames: 44_100)
    precondition(meter.nextLevel() == 0)
    while let level = meter.nextLevel() { precondition(level == 0) }
  }
}
