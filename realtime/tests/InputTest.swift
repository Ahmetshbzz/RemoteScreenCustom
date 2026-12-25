import Foundation

// No real key / mouse events: an invalid command and dragMove without a
// held mouse button exercise the helper's actual parser and validation.
@main struct InputTest {
  @MainActor static func main() {
    var permitted = true
    let input = Input(permissions: { permitted })
    for line in [
      "{", "[]", "{}", "{\"action\":\"input\",\"kind\":\"key\",\"key\":\"invalid\"}",
      "{\"action\":\"input\",\"kind\":\"dragEnd\",\"x\":2,\"y\":0}",
      "{\"action\":\"input\",\"kind\":\"dragMove\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":1}",
      "{\"action\":\"input\",\"kind\":\"tap\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":true}",
      "{\"action\":\"input\",\"kind\":\"tap\",\"x\":0.5,\"y\":0.5,\"latencyProbe\":-1}"
    ] {
      precondition(input.receive(line) == .rejected)
    }
    let valid = "{\"action\":\"input\",\"kind\":\"dragMove\",\"x\":0.5,\"y\":0.5}"
    precondition(input.receive(valid) == .accepted)
    permitted = false
    precondition(input.receive(valid) == .permissionLost)
    permitted = true
    precondition(input.receive(valid) == .accepted)
    print("PASS input parser: rejected malformed events; retained input state; permission loss distinct")
  }
}
