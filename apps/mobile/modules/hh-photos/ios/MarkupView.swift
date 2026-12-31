import ExpoModulesCore
import ImageIO
import UIKit

/// The surrounding preview owns zoom. Strokes live in oriented image pixels,
/// so a different zoom, pan or viewport never moves a mark relative to the photo.
final class MarkupView: ExpoView, UIGestureRecognizerDelegate {
  let onMarkupChange = EventDispatcher()
  let onImageError = EventDispatcher()
  var rectangle = false

  private let photo = UIImageView()
  private var strokes: [CAShapeLayer] = []
  private var drawing: CAShapeLayer?
  private var start = CGPoint.zero
  private var path = UIBezierPath()
  private var loadID: String?
  private lazy var pen = UIPanGestureRecognizer(target: self, action: #selector(drawStroke(_:)))

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    photo.clipsToBounds = true
    photo.isUserInteractionEnabled = true
    addSubview(photo)
    pen.maximumNumberOfTouches = 1
    pen.delegate = self
    photo.addGestureRecognizer(pen)
  }

  func load(_ image: [String: String]) {
    // Expo may reapply all native props when only the drawing tool changes.
    guard let id = image["id"], id != loadID, let base64 = image["base64"] else { return }
    loadID = id
    clearStrokes()
    photo.image = nil
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let image = Self.decode(base64)
      DispatchQueue.main.async { [weak self] in
        guard let self, self.loadID == id else { return }
        guard let image else { self.onImageError(); return }
        self.photo.image = image
        self.setNeedsLayout()
      }
    }
  }

  private static func decode(_ base64: String) -> UIImage? {
    guard let data = Data(base64Encoded: base64),
          let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    // Bound decoded memory even for highly compressed originals. Markup of an
    // animation is a still copy. The normal save action preserves all frames.
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 4096,
      kCGImageSourceShouldCacheImmediately: true
    ]
    guard let pixels = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
      else { return nil }
    return UIImage(cgImage: pixels)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let size = photo.image?.size, !bounds.isEmpty else { return }
    let scale = min(bounds.width / size.width, bounds.height / size.height)
    photo.bounds = CGRect(origin: .zero, size: size)
    photo.center = CGPoint(x: bounds.midX, y: bounds.midY)
    photo.transform = CGAffineTransform(scaleX: scale, y: scale)
  }

  // A single finger draws. Leave two-finger pans and pinches to the preview.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                         shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
    other === (other.view as? UIScrollView)?.panGestureRecognizer
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    start = touch.location(in: photo)
    return true
  }

  @objc private func drawStroke(_ gesture: UIPanGestureRecognizer) {
    let point = gesture.location(in: photo)
    if gesture.state == .began {
      let layer = CAShapeLayer()
      layer.fillColor = nil
      layer.lineCap = .round
      layer.lineJoin = .round
      layer.strokeColor = UIColor(red: 1, green: 0.19, blue: 0.16, alpha: 1).cgColor
      let width = photo.convert(photo.bounds, to: nil).width
      layer.lineWidth = 3 * photo.bounds.width / max(1, width)
      photo.layer.addSublayer(layer)
      drawing = layer
      path = UIBezierPath()
      path.move(to: start)
    }
    guard let drawing else { return }
    if gesture.state == .cancelled || gesture.state == .failed {
      drawing.removeFromSuperlayer()
      self.drawing = nil
      return
    }
    if rectangle {
      path = UIBezierPath(rect: CGRect(x: start.x, y: start.y, width: point.x - start.x,
                                       height: point.y - start.y).standardized)
    } else {
      path.addLine(to: point)
    }
    drawing.path = path.cgPath
    if gesture.state == .ended {
      strokes.append(drawing)
      self.drawing = nil
      onMarkupChange(["count": strokes.count])
    }
  }

  func undoStroke() {
    strokes.popLast()?.removeFromSuperlayer()
    onMarkupChange(["count": strokes.count])
  }

  func clearStrokes() {
    drawing?.removeFromSuperlayer()
    drawing = nil
    strokes.forEach { $0.removeFromSuperlayer() }
    strokes.removeAll()
    onMarkupChange(["count": 0])
  }

  func exportImage(maxBytes: Int, promise: Promise) {
    guard let original = photo.image, !strokes.isEmpty else {
      promise.reject("E_NO_MARKUP", "There is no markup to export.")
      return
    }
    // Snapshot immutable paths on the main thread. Do not capture the screen,
    // which would include the current crop, controls and background.
    let marks = strokes.compactMap { layer -> (CGPath, CGFloat, CGColor)? in
      guard let path = layer.path, let color = layer.strokeColor else { return nil }
      return (path, layer.lineWidth, color)
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.preferredRange = .standard
      let output = UIGraphicsImageRenderer(size: original.size, format: format).image { context in
        original.draw(at: .zero)
        let cg = context.cgContext
        cg.setLineCap(.round)
        cg.setLineJoin(.round)
        for (path, width, color) in marks {
          cg.setStrokeColor(color)
          cg.setLineWidth(width)
          cg.addPath(path)
          cg.strokePath()
        }
      }
      // A compressed source photo can exceed the attachment limit as a PNG.
      // Keep transparency and bound the copy before crossing the JS bridge.
      var encoded = output.pngData()
      if let count = encoded?.count, count > maxBytes {
        let side = sqrt(CGFloat(maxBytes) / 5).rounded(.down)
        encoded = output.preparingThumbnail(of: CGSize(width: side, height: side))?.pngData()
      }
      guard let png = encoded, png.count <= maxBytes else {
        promise.reject("E_MARKUP_EXPORT", "Could not encode the marked image.")
        return
      }
      let thumbnail = output.preparingThumbnail(of: CGSize(width: 112, height: 112))
      promise.resolve([
        "base64": png.base64EncodedString(),
        "thumbnail": thumbnail?.pngData()?.base64EncodedString() ?? "",
        "id": UUID().uuidString
      ])
    }
  }
}
