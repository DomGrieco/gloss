import AppKit
import Foundation

let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels,
            pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0)!
        let context = NSGraphicsContext(bitmapImageRep: image)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        let factor = CGFloat(pixels)/1024
        let cg = context.cgContext
        cg.scaleBy(x: factor, y: factor)
        let rect = NSRect(x: 100, y: 100, width: 824, height: 824)
        let surface = NSBezierPath(roundedRect: rect, xRadius: 185, yRadius: 185)
        cg.saveGState()
        cg.setShadow(offset: CGSize(width: 0, height: -10 * factor), blur: 14 * factor,
                     color: NSColor.black.withAlphaComponent(0.22).cgColor)
        NSColor.systemIndigo.setFill()
        surface.fill()
        cg.restoreGState()
        NSGradient(starting: NSColor(srgbRed: 0.39, green: 0.51, blue: 1, alpha: 1),
                   ending: NSColor(srgbRed: 0.21, green: 0.18, blue: 0.76, alpha: 1))!
            .draw(in: surface, angle: -65)
        NSColor.white.withAlphaComponent(0.3).setStroke()
        surface.lineWidth = 4
        surface.stroke()
        let waveform = NSBezierPath()
        let spans: [(Int, Int)] = [(443, 540), (369, 645), (285, 738), (359, 684), (422, 733), (508, 596)]
        for (i, span) in spans.enumerated() {
            let x = 257 + i * 102
            waveform.move(to: NSPoint(x: x, y: span.0))
            waveform.line(to: NSPoint(x: x, y: span.1))
        }
        waveform.lineWidth = 63
        waveform.lineCapStyle = .round
        NSColor.white.setStroke()
        waveform.stroke()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let name = "icon_\(size)x\(size)\(suffix).png"
        try image.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name))
    }
}
