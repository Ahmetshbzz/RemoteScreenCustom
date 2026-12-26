import Carbon
import Foundation

// Çalıştıran macOS kullanıcısının tercihlerini güncelle. Diğer giriş kaynakları korunur.
let sourceID = "com.apple.keylayout.Turkish-QWERTY-PC"
let filter = [kTISPropertyInputSourceID as String: sourceID] as CFDictionary
guard let sources = TISCreateInputSourceList(filter, true)?.takeRetainedValue() as? [TISInputSource],
      let keyboard = sources.first else {
  fputs("Türkçe Q giriş kaynağı bulunamadı.\n", stderr)
  exit(1)
}
let domain = kCFPreferencesAnyApplication
let user = kCFPreferencesCurrentUser
let host = kCFPreferencesAnyHost
let key = "AppleLanguages" as CFString
let previous = CFPreferencesCopyValue(key, domain, user, host) as? [String] ?? Locale.preferredLanguages
let languages = ["tr-TR"] + previous.filter { $0 != "tr" && !$0.hasPrefix("tr-") }
if CommandLine.arguments.contains("--check") {
  print("Türkçe Q hazır: \(sourceID), dil: \(languages[0])")
  exit(0)
}
CFPreferencesSetValue(key, languages as CFArray, domain, user, host)
guard CFPreferencesSynchronize(domain, user, host),
      TISEnableInputSource(keyboard) == noErr,
      TISSelectInputSource(keyboard) == noErr,
      let selected = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
      let id = TISGetInputSourceProperty(selected, kTISPropertyInputSourceID),
      Unmanaged<CFString>.fromOpaque(id).takeUnretainedValue() as String == sourceID else {
  fputs("Türkçe dil ve klavye ayarları uygulanamadı. Grafik oturumunda yeniden deneyin.\n", stderr)
  exit(1)
}
print("Türkçe Q seçildi. Sistem dilinin tüm uygulamalara yansıması için oturumu kapatıp açın.")
