#!/usr/bin/env python3
"""Exercise the actual watchdog without network, launchd, or the real HOME."""
import os
import pathlib
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "service/watchdog.sh"

class WatchdogTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        home = pathlib.Path(self.temp.name)
        self.support = home / "Library/Application Support/RemoteScreenCustom"
        self.support.mkdir(parents=True)
        (self.support / "public-url").write_text("https://example.invalid\n")
        bin_dir = home / "bin"
        bin_dir.mkdir()
        self.calls = home / "calls"
        self.calls.touch()
        mocks = {
            "date": '#!/bin/sh\ncase "$1" in +%s) echo "$NOW";; *) echo timestamp;; esac\n',
            "curl": '#!/bin/sh\nfor url do :; done\ncase "$url" in http://127.0.0.1:*) echo "$LOCAL" | tr -d "\\n";; *) echo "$PUBLIC" | tr -d "\\n";; esac\n',
            "launchctl": '#!/bin/sh\nif [ "$1" = print ]; then\n  [ "$RUNNING" = yes ] && printf "\\tstate = running\\n"\nelse\n  echo "$*" >> "$CALLS"\nfi\n',
        }
        for name, body in mocks.items():
            f = bin_dir / name
            f.write_text(body)
            f.chmod(0o700)
        self.env = {**os.environ, "HOME": str(home), "PATH": f"{bin_dir}:/usr/bin:/bin",
                    "CALLS": str(self.calls)}
        self.now = 1_800_000_000

    def tick(self, local="403", public="200", running="yes", jump=15):
        self.now += jump
        subprocess.run(["/bin/sh", str(SCRIPT)], check=True,
                       env={**self.env, "NOW": str(self.now), "LOCAL": local,
                            "PUBLIC": public, "RUNNING": running}, capture_output=True)
        return self.calls.read_text().splitlines()

    def test_isolated_failures_reset(self):
        self.assertEqual(self.tick(public="503"), [])
        self.assertEqual(self.tick(public="000"), [])
        self.assertEqual(self.tick(public="200"), [])
        self.assertEqual(self.tick(public="503"), [])
        self.assertEqual(self.tick(public="503"), [])
        self.assertIn("kickstart -k", self.tick(public="503")[0])
        self.assertIn(".tunnel", self.tick(public="503")[0])
        # Cooldown protects a live session even during a persistent outage.
        for _ in range(5): self.assertEqual(len(self.tick(public="503")), 1)
        self.assertEqual(len(self.tick(public="503", jump=121)), 2)

    def test_local_outage_never_restarts_tunnel(self):
        for _ in range(2): self.assertEqual(self.tick(local="000", public="502"), [])
        calls = self.tick(local="503", public="502")
        self.assertEqual(len(calls), 1)
        self.assertIn(".panel", calls[0])
        self.assertEqual(self.tick(local="403", public="200"), calls)

    def test_missing_tunnel_targeted_start_and_healthy_auth(self):
        for _ in range(2): self.assertEqual(self.tick(public="000", running="no"), [])
        calls = self.tick(public="000", running="no")
        self.assertEqual(len(calls), 1)
        self.assertTrue(calls[0].startswith("kickstart gui/"))
        self.assertIn(".tunnel", calls[0])
        self.assertEqual(self.tick(public="401", running="no"), calls)

    def test_corrupt_state_not_executed(self):
        (self.support / "watchdog.state").write_text("bogus 999 0 0\n")
        self.assertEqual(self.tick(public="500"), [])
        self.assertEqual(self.tick(public="500"), [])
        self.assertIn(".tunnel", self.tick(public="500")[0])

if __name__ == "__main__":
    unittest.main()
