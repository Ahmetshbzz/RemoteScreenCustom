const translations = {
  tr: {
    previous: "Önceki masaüstü",
    next: "Sonraki masaüstü",
    enter: "Tam ekran",
    leave: "Küçült",
    failed: "Tam ekran açılamadı",
    screen: "Mac ekranı",
    hint: "Yazmak için ekrana tıkla · Ctrl + tekerlek ile büyüt · Shift + Esc ile odağı bırak",
  },
  en: {
    previous: "Previous desktop",
    next: "Next desktop",
    enter: "Full screen",
    leave: "Exit full screen",
    failed: "Full screen unavailable",
    screen: "Mac screen",
    hint: "Click to type · Ctrl + wheel to zoom · Shift + Esc to release focus",
  },
};

export const desktopLabels =
  (document.documentElement.lang.split("-")[0] === "tr" ? translations.tr : translations.en);
