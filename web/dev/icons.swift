// Makes the app icons from the round logo: swift dev/icons.swift dev/logo.jpg public
// Devices keep these files: after changing the picture, change the file names too (here and where they are used).
import AppKit
let logo = NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))!
let circle = NSRect(x: 15, y: 17, width: 1406, height: 1406) // the badge inside the 1440 px picture, from its bottom left
/// [scale]: how much of the icon the badge fills. [solid]: purple behind it, for phones that don't allow see-through icons.
func icon(_ name: String, _ px: Int, _ scale: CGFloat, solid: Bool) {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  let context = NSGraphicsContext(bitmapImageRep: rep)!; context.imageInterpolation = .high; NSGraphicsContext.current = context
  let size = CGFloat(px)
  if solid { NSColor(deviceRed: 0.17, green: 0.03, blue: 0.21, alpha: 1).setFill(); NSRect(x: 0, y: 0, width: size, height: size).fill() }
  let to = NSRect(x: 0, y: 0, width: size, height: size).insetBy(dx: size * (1 - scale) / 2, dy: size * (1 - scale) / 2)
  NSBezierPath(ovalIn: to).addClip()
  logo.draw(in: to, from: circle, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: [.interpolation: NSImageInterpolation.high.rawValue])
  context.flushGraphics()
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[2] + "/" + name))
}
icon("logo-180.png", 180, 0.96, solid: true); icon("logo-192.png", 192, 1, solid: false); icon("logo-512.png", 512, 1, solid: false)
icon("logo-maskable.png", 512, 0.8, solid: true) // Android may cut off everything outside the middle 80%.
