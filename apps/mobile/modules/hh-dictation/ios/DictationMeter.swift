import Accelerate
import Foundation

/// Measure fixed audio windows even if the input node batches several into one tap.
struct DictationMeter {
  static let interval: TimeInterval = 1.0 / 30
  private let windowFrames: Int
  private var frames = 0
  private var energy: Float = 0

  // Keep at most 200 ms of real samples. A stalled UI should resume with recent audio.
  private var levels = [Float](repeating: 0, count: 6)
  private var writeIndex = 0
  private var pending = 0

  init(sampleRate: Double) {
    windowFrames = max(1, Int((sampleRate * Self.interval).rounded()))
  }

  mutating func append(_ samples: UnsafePointer<Float>, count: Int, stride: Int) {
    var offset = 0
    while offset < count {
      let length = min(count - offset, windowFrames - frames)
      var sum: Float = 0
      vDSP_svesq(samples + offset * stride, vDSP_Stride(stride), &sum, vDSP_Length(length))
      energy += sum
      frames += length
      offset += length
      if frames == windowFrames {
        // 10 log10(mean square) is 20 log10(RMS). Map -56…-10 dBFS to 0…1.
        let db = 10 * log10(max(energy / Float(frames), 1e-12))
        levels[writeIndex] = min(1, max(0, (db + 56) / 46))
        writeIndex = (writeIndex + 1) % levels.count
        pending = min(pending + 1, levels.count)
        frames = 0
        energy = 0
      }
    }
  }

  mutating func nextLevel() -> Float? {
    guard pending > 0 else { return nil }
    let index = (writeIndex + levels.count - pending) % levels.count
    pending -= 1
    return levels[index]
  }
}
