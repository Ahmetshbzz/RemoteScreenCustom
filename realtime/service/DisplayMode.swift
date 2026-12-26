import Foundation
import CoreGraphics

// Sadece gerçek piksel boyutu eşleşen bir mod kullan; sanal büyütme yapma.
func preferredDisplayMode(_ modes: [CGDisplayMode], preference: String = "2048x1280") -> CGDisplayMode? {
  if preference == "2048x1280" {
    return modes.filter { $0.width == 1024 && $0.height == 640 &&
      $0.pixelWidth == 2048 && $0.pixelHeight == 1280 && $0.isUsableForDesktopGUI() }
      .max { $0.refreshRate < $1.refreshRate }
  }
  guard preference == "1920x1200" else { return nil }
  return modes.filter { $0.pixelWidth == 1920 && $0.pixelHeight == 1200 && $0.isUsableForDesktopGUI() }
    .sorted { a, b in
      let aRetina = a.width < a.pixelWidth, bRetina = b.width < b.pixelWidth
      if aRetina != bRetina { return aRetina }
      if a.refreshRate != b.refreshRate { return a.refreshRate > b.refreshRate }
      return a.ioDisplayModeID < b.ioDisplayModeID
    }.first
}

@discardableResult
func prepareDisplayMode(_ preference: String) -> Bool {
  guard preference != "keep" else { return false }
  let display = CGMainDisplayID()
  guard let current = CGDisplayCopyDisplayMode(display) else {
    fputs("[display] current mode unavailable; unchanged\n", stderr); return false
  }
  let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
  guard let modes = CGDisplayCopyAllDisplayModes(display, options) as? [CGDisplayMode],
        let preferred = preferredDisplayMode(modes, preference: preference) else {
    fputs("[display] \(preference) unavailable; original mode unchanged\n", stderr); return false
  }
  if current.ioDisplayModeID == preferred.ioDisplayModeID { return true }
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
  guard let actual = CGDisplayCopyDisplayMode(display), actual.pixelWidth == preferred.pixelWidth, actual.pixelHeight == preferred.pixelHeight,
        actual.width == preferred.width, actual.height == preferred.height else {
    fputs("[display] target not confirmed; restoring original mode\n", stderr)
    var rollback: CGDisplayConfigRef?
    if CGBeginDisplayConfiguration(&rollback) == .success, let rollback {
      if CGConfigureDisplayWithDisplayMode(rollback, display, current, nil) == .success {
        _ = CGCompleteDisplayConfiguration(rollback, .forSession)
      } else { CGCancelDisplayConfiguration(rollback) }
    }
    return false
  }
  fputs("[display] actual=\(preference) logical=\(actual.width)x\(actual.height) refresh=\(actual.refreshRate)\n", stderr)
  return true
}
