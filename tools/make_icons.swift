// Рисует PNG-иконки приложения: фон #faf9f6, чёрная надпись «текст» шрифтом Courier New.
// Запуск (на Mac): swift tools/make_icons.swift
import AppKit

let bg = NSColor(srgbRed: 0xFA / 255.0, green: 0xF9 / 255.0, blue: 0xF6 / 255.0, alpha: 1)
let fg = NSColor(srgbRed: 0x11 / 255.0, green: 0x11 / 255.0, blue: 0x11 / 255.0, alpha: 1)
let text = "текст"

let scriptDir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
let outDir = scriptDir.deletingLastPathComponent().appendingPathComponent("icons")

func draw(size: Int, to url: URL) {
    let s = CGFloat(size)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
                               bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                               colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    bg.setFill()
    NSRect(x: 0, y: 0, width: s, height: s).fill()

    // Надпись занимает ~60% ширины, чтобы влезть в безопасную зону маскируемой иконки Android.
    let font = NSFont(name: "Courier New", size: s * 0.2) ?? NSFont.monospacedSystemFont(ofSize: s * 0.2, weight: .regular)
    let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: fg,
        .strokeColor: fg,
        .strokeWidth: -2.5,   // отрицательное значение = заливка + обводка, чуть утолщает буквы
    ]
    let str = NSAttributedString(string: text, attributes: attrs)
    let b = str.size()
    // Центрируем по высоте строчных букв, а не по всей высоте строки.
    // draw(at:) ставит низ строки (с учётом выносных элементов) в точку y, базовая линия выше на |descender|.
    let baseline = s / 2 - font.xHeight / 2
    str.draw(at: NSPoint(x: (s - b.width) / 2, y: baseline + font.descender))

    NSGraphicsContext.restoreGraphicsState()
    let data = rep.representation(using: .png, properties: [:])!
    try! data.write(to: url)
    print("готово:", url.lastPathComponent)
}

try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
for (name, size) in [("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)] {
    draw(size: size, to: outDir.appendingPathComponent(name))
}
