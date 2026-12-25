import Foundation
import CoreGraphics

// Sadece gerçek piksel boyutu eşleşen bir mod kullan; sanal büyütme yapma.
func preferredDisplayMode(_ modes: [CGDisplayMode]) -> CGDisplayMode? {
  modes.filter { $0.pixelWidth == 1920 && $0.pixelHeight == 1200 && $0.isUsableForDesktopGUI() }
    .sorted { a, b in
      let aRetina = a.width < a.pixelWidth, bRetina = b.width < b.pixelWidth
      if aRetina != bRetina { return aRetina }
      if a.refreshRate != b.refreshRate { return a.refreshRate > b.refreshRate }
      return a.ioDisplayModeID < b.ioDisplayModeID
    }.first
}

@discardableResult
func prepareDisplayMode(_ preference: String) -> Bool {
  guard preference == "1920x1200" else { return false }
  let display = CGMainDisplayID()
  guard let current = CGDisplayCopyDisplayMode(display) else {
    fputs("[display] current mode unavailable; unchanged\n", stderr); return false
  }
  if current.pixelWidth == 1920 && current.pixelHeight == 1200 {
    fputs("[display] actual=1920x1200 already active\n", stderr); return true
  }
  let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
  guard let modes = CGDisplayCopyAllDisplayModes(display, options) as? [CGDisplayMode],
        let preferred = preferredDisplayMode(modes) else {
    fputs("[display] 1920x1200 unavailable; original mode unchanged\n", stderr); return false
  }
  var config: CGDisplayConfigRef?
  guard CGBeginDisplayConfiguration(&config) == .success, let config else {
    fputs("[display] configuration unavailable; original mode unchanged\n", stderr); return false
  }
  guard CGConfigureDisplayWithDisplayMode(config, display, preferred, nil) == .success else {
    CGCancelDisplayConfiguration(config)
    fputs("[display] mode rejected; original mode unchanged\n", stderr); return false
  }
  // Uygulama ömrü değil, GUI oturumu boyunca geçerli olmalı. Yeni oturumda Panel tekrar uygular.
  guard CGCompleteDisplayConfiguration(config, .forSession) == .success else {
    fputs("[display] configuration failed; existing mode preserved\n", stderr); return false
  }
  guard let actual = CGDisplayCopyDisplayMode(display), actual.pixelWidth == 1920, actual.pixelHeight == 1200 else {
    fputs("[display] target not confirmed; restoring original mode\n", stderr)
    var rollback: CGDisplayConfigRef?
    if CGBeginDisplayConfiguration(&rollback) == .success, let rollback {
      if CGConfigureDisplayWithDisplayMode(rollback, display, current, nil) == .success {
        _ = CGCompleteDisplayConfiguration(rollback, .forSession)
      } else { CGCancelDisplayConfiguration(rollback) }
    }
    return false
  }
  fputs("[display] actual=1920x1200 logical=\(actual.width)x\(actual.height) refresh=\(actual.refreshRate)\n", stderr)
  return true
}
