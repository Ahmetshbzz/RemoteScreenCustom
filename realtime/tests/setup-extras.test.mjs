import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// İsteğe bağlı kurulum testini ana Node test akışına dahil et.
test("setup installs and verifies extra apps only when requested", () => {
  execFileSync("bash", [fileURLToPath(new URL("./setup_extras.sh", import.meta.url))], {
    encoding: "utf8", stdio: "pipe", timeout: 60000,
  });
});
