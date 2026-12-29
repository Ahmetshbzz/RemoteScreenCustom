import AppKit

// Bu sentetik ağaçta isim, alan değeri, seçim, gerçek pencere ve sistem girdi olayı yok.
@main struct FieldMapTest {
  @MainActor static func main() async {
    func check(_ condition: Bool) { precondition(condition) }
    let win = CGRect(x: 100, y: 80, width: 900, height: 600)
    let tab = CGRect(x: 110, y: 104, width: 290, height: 30)
    let bar = CGRect(x: 200, y: 127, width: 650, height: 29)
    let composer = CGRect(x: 133, y: 573, width: 542, height: 65)
    let tree: [FieldShape] = [
      .init(role: "AXWindow", kind: nil, rect: win),  // 0
      .init(role: "AXTextArea", kind: 1, rect: win),  // 1 büyük terminal
      .init(role: "AXRadioButton", kind: 0, rect: tab),  // 2 üstteki terminal sekmesi
      .init(role: "AXTextField", kind: 1, rect: bar),  // 3 adres
      .init(role: "AXTextArea", kind: 1, rect: composer),  // 4 yerel mesaj editörü
      .init(role: "AXStaticText", kind: nil, rect: composer),  // 5 editörün içindeki alt öğe
      .init(role: "AXButton", kind: 0, rect: composer),  // 6 ör. gönderme düğmesi
      .init(role: "AXSecureTextField", kind: 2, rect: bar),  // 7 parola
      .init(role: "AXTab", kind: 0, rect: tab),  // 8
      .init(role: "AXToolbar", kind: nil, rect: win),  // 9
      .init(role: "AXGroup", kind: nil, rect: win),  // 10
      .init(role: "AXGroup", kind: nil, rect: bar),  // 11
      .init(role: "AXToolbar", kind: nil, rect: bar),  // 12 (nested adapter)
    ]
    let parents: [Int: Int] = [1: 0, 2: 1, 3: 9, 4: 0, 5: 4, 6: 4, 7: 9, 8: 1, 9: 0, 11: 12, 12: 3]
    func lookup(_ node: Int?, _ p: CGPoint) -> (CGRect, Int)? {
      resolveField(node, point: p, window: win, shape: { tree[$0] }, parent: { parents[$0] })
    }
    let top = CGPoint(x: tab.midX, y: tab.midY)
    let bottom = CGPoint(x: composer.midX, y: composer.midY)
    let chrome = CGPoint(x: bar.midX, y: bar.midY)
    precondition(lookup(2, top)?.1 == 0 && lookup(8, top)?.1 == 0 && lookup(1, top)?.1 == 0)
    precondition(lookup(1, bottom)?.1 == 1 && lookup(1, bottom)!.0.minY >= win.minY + 68)
    precondition(
      lookup(3, chrome)?.0 == bar && lookup(5, bottom)?.0 == composer && lookup(6, bottom)?.1 == 0)
    precondition(
      lookup(nil, chrome) == nil && lookup(10, chrome) == nil && lookup(7, chrome)?.1 == 2)
    precondition(lookup(9, top) == nil && lookup(9, chrome) == nil)
    precondition(lookup(11, chrome)?.0 == bar)
    precondition(
      focusedTarget(tree[3], point: chrome, window: win, belongsToWindow: true)?.0 == bar)
    precondition(
      focusedTarget(tree[4], point: bottom, window: win, belongsToWindow: true)?.0 == composer)
    precondition(focusedTarget(tree[3], point: chrome, window: win, belongsToWindow: false) == nil)
    precondition(focusedTarget(tree[1], point: top, window: win, belongsToWindow: true) == nil)
    precondition(focusedTarget(tree[2], point: top, window: win, belongsToWindow: true) == nil)
    precondition(focusedTarget(tree[3], point: bottom, window: win, belongsToWindow: true) == nil)
    precondition(matchingWindowBounds(win, win.offsetBy(dx: 1, dy: 2)))
    precondition(!matchingWindowBounds(win, win.offsetBy(dx: 30, dy: 30)))
    let directBlock: [Double] = [0, 0, 0.2, 0.1, 0]
    let focusedWire: [Double] = [0.4, 0.7, 0.2, 0.1, 1]
    var attempted = 0
    precondition(
      fieldResult(
        directBlock,
        focus: {
          attempted += 1
          return focusedWire
        }) == directBlock && attempted == 0)
    precondition(
      fieldResult(
        nil,
        focus: {
          attempted += 1
          return focusedWire
        }) == focusedWire && attempted == 1)
    precondition(fieldResult(nil, focus: { nil }) == nil)
    precondition(fieldKeyboardKind("AXGroup", enabled: true, editable: true) == 1)
    precondition(fieldKeyboardKind("AXTextField", enabled: false, editable: true) == 0)
    precondition(fieldKeyboardKind("AXTextArea", enabled: true, editable: false) == 0)
    let display = CGRect(x: 0, y: 0, width: 1920, height: 1200)
    let cover = CGRect(x: 0, y: 0, width: 450, height: 1200)
    let remaining = FieldGeometry.parts(composer, behind: cover)
    precondition(remaining.count == 1 && remaining[0].minX == 450)
    precondition(FieldGeometry.parts(composer, behind: display).isEmpty)
    let wire = FieldGeometry.wire(composer, 1, display: display)!
    precondition(wire.count == 5 && wire[4] == 1 && wire[0] == composer.minX / display.width)
    precondition(fieldSamplePoints(win, display).allSatisfy { win.contains($0) })
    for name in ["fieldProbe", "fieldTap"] {
      let positive = fieldMessage(name, 41, wire)
      let unknown = fieldMessage(name, 42, nil)
      let negative = fieldMessage(name, 43, [0, 0, 0.2, 0.2, 0])
      let mic = fieldMessage(name, 44, [0, 0, 0.1, 0.1, 3])
      precondition(positive[name] as? Int == 41 && positive["fieldRect"] as? [Double] == wire)
      precondition(unknown["fieldType"] as? Int == -1 && unknown["fieldRect"] == nil)
      precondition(negative["fieldType"] as? Int == 0 && mic["fieldType"] as? Int == 0)
    }
    let revision = FieldEpoch()
    let original = revision.read()
    revision.suspend(true)
    revision.suspend(false)
    precondition(revision.awaitActive() == original + 2)
    var probes = [Int]()
    let input = Input(permissions: { true }, readField: { id, _ in probes.append(id) })
    check(
      await input.receive(#"{"action":"input","kind":"fieldProbe","probeID":7,"x":0.5,"y":0.9}"#)
        == .accepted)
    check(
      await input.receive(#"{"action":"input","kind":"fieldProbe","probeID":-1,"x":0.5,"y":0.9}"#)
        == .rejected)
    check(
      await input.receive(#"{"action":"input","kind":"fieldProbe","probeID":1,"x":-0.1,"y":0.9}"#)
        == .rejected)
    precondition(input.dragging == nil && probes == [7])
    print(
      "PASS native field map: strict hit ancestry, terminal tab/chrome, toolbar and composer, privacy, occlusion, unknown/blocked acknowledgements, suspend/resume and read-only input probe"
    )
  }
}
