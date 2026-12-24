import ExpoModulesCore
import Foundation
import ImageIO
import Photos

public final class HhPhotosModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HhPhotos")

    View(MarkupView.self) {
      Events("onMarkupChange", "onImageError")
      Prop("imageData") { (view, data: [String: String]) in view.load(data) }
      Prop("tool") { (view, tool: String) in view.rectangle = tool == "rectangle" }
      AsyncFunction("undo") { view in view.undoStroke() }
      AsyncFunction("clear") { view in view.clearStrokes() }
      AsyncFunction("exportImage") { (view: MarkupView, maxBytes: Int, promise: Promise) in
        view.exportImage(maxBytes: maxBytes, promise: promise)
      }
    }

    AsyncFunction("saveImage") { (base64: String) async throws -> String in
      guard let data = Data(base64Encoded: base64),
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            CGImageSourceGetCount(source) > 0 else {
        throw CocoaError(.fileReadCorruptFile)
      }
      let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
      guard status == .authorized || status == .limited else { return "denied" }

      // Keep original pixels, animation and metadata instead of saving a rendered preview.
      try await PHPhotoLibrary.shared().performChanges {
        PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
      }
      return "saved"
    }
  }
}
