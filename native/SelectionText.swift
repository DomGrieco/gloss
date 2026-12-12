import Foundation
import Vision

// One user-selected crop travels over stdin. No screen access, clipboard,
// temporary file, network access or persistent recognition state is needed.
func recognizeSelection() throws -> String {
    let input = try FileHandle.standardInput.readToEnd() ?? Data()
    guard !input.isEmpty, input.count <= 1_500_000 else { return "" }
    let recognition = VNRecognizeTextRequest()
    recognition.recognitionLevel = .accurate
    recognition.usesLanguageCorrection = false
    if #available(macOS 13, *) { recognition.automaticallyDetectsLanguage = true }
    try VNImageRequestHandler(data: input).perform([recognition])
    let lines = (recognition.results ?? []).compactMap { observation -> String? in
        guard let best = observation.topCandidates(1).first, best.confidence >= 0.35 else { return nil }
        return best.string
    }
    return String(lines.joined(separator: "\n").prefix(2000))
}

do {
    let text = try recognizeSelection()
    try FileHandle.standardOutput.write(contentsOf: Data(text.utf8))
} catch {
    exit(1)
}
