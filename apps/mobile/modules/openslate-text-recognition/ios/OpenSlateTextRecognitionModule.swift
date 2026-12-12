import ExpoModulesCore
import ImageIO
import Vision

/// Reads the text in an image file with Apple Vision. Everything happens on the
/// device: Vision's text recogniser is part of iOS and makes no network request.
///
/// The image is decoded as a thumbnail no larger than `maxDimension` pixels on
/// its longest side (ImageIO never decodes the full size picture), so a 48
/// megapixel photo does not use the memory of an iPad with 2 GB. The thumbnail
/// has the photo's rotation applied, so Vision sees it upright.
public class OpenSlateTextRecognitionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenSlateTextRecognition")

    // recognizeAsync(uri, maxDimension) -> { width, height, blocks: [{ text, x, y, width, height, confidence, corners }] }
    // Boxes and corners are fractions of the image, origin at the top left.
    AsyncFunction("recognizeAsync") { (uri: String, maxDimension: Int) -> [String: Any] in
      return try Self.recognize(uri: uri, maxDimension: maxDimension)
    }
    .runOnQueue(DispatchQueue.global(qos: .userInitiated))
  }

  private static func recognize(uri: String, maxDimension: Int) throws -> [String: Any] {
    let url = uri.hasPrefix("/") ? URL(fileURLWithPath: uri) : URL(string: uri)
    guard let fileUrl = url, fileUrl.isFileURL else {
      throw RecognitionException("Only a file on this device can be read.")
    }
    guard let source = CGImageSourceCreateWithURL(fileUrl as CFURL, nil) else {
      throw RecognitionException("Could not open that picture.")
    }

    var longest = 0
    if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
       let w = props[kCGImagePropertyPixelWidth] as? Int,
       let h = props[kCGImagePropertyPixelHeight] as? Int {
      longest = max(w, h)
    }
    let limit = max(256, maxDimension)
    let target = longest > 0 ? min(limit, longest) : limit
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: target,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      throw RecognitionException("Could not read that picture.")
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    if #available(iOS 16.0, *) {
      request.revision = VNRecognizeTextRequestRevision3
      request.automaticallyDetectsLanguage = true
    }

    do {
      try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    } catch {
      throw RecognitionException("Text recognition failed on this device.")
    }

    var blocks: [[String: Any]] = []
    for observation in request.results ?? [] {
      guard let best = observation.topCandidates(1).first else { continue }
      let box = observation.boundingBox
      // Vision's origin is the bottom left; the app uses the top left. The corners follow the
      // line itself, so a photo taken at an angle can be straightened on the JS side.
      func point(_ p: CGPoint) -> [String: Double] { ["x": Double(p.x), "y": Double(1.0 - p.y)] }
      blocks.append([
        "text": best.string,
        "x": Double(box.minX),
        "y": Double(1.0 - box.maxY),
        "width": Double(box.width),
        "height": Double(box.height),
        "confidence": Double(best.confidence),
        "corners": [
          "topLeft": point(observation.topLeft),
          "topRight": point(observation.topRight),
          "bottomLeft": point(observation.bottomLeft),
          "bottomRight": point(observation.bottomRight),
        ],
      ])
    }
    return ["width": image.width, "height": image.height, "blocks": blocks]
  }
}

private final class RecognitionException: GenericException<String> {
  override var reason: String { param }

  init(_ message: String) {
    super.init(message)
  }
}
