#!/usr/bin/env python3
"""Exercise the actual watchdog without network, launchd, or the real HOME."""
import os
import pathlib
import plistlib
import sys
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
            "curl": '#!/bin/sh\nfor url do :; done\ncase "$url" in http://127.0.0.1:*) case " $* " in *" --connect-timeout "*) LOCAL="$RECHECK";; esac; echo "$LOCAL" | tr -d "\\n";; *) echo "$PUBLIC" | tr -d "\\n";; esac\n',
            "launchctl": '#!/bin/sh\nif [ "$1" = print ]; then\n  [ "$RUNNING" = yes ] && printf "\\tstate = running\\n"\nelse\n  echo "$*" >> "$CALLS"\nfi\n',
        }
        for name, body in mocks.items():
            f = bin_dir / name
            f.write_text(body)
            f.chmod(0o700)
        self.env = {**os.environ, "HOME": str(home), "PATH": f"{bin_dir}:/usr/bin:/bin",
                    "CALLS": str(self.calls)}
        self.now = 1_800_000_000

    def tick(self, local="403", public="200", running="yes", jump=15, recheck=None):
        self.now += jump
        subprocess.run(["/bin/sh", str(SCRIPT)], check=True,
                       env={**self.env, "NOW": str(self.now), "LOCAL": local,
                            "PUBLIC": public, "RUNNING": running, "RECHECK": recheck or local}, capture_output=True)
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

    def test_recovered_local_panel_keeps_live_connections(self):
        for _ in range(2): self.assertEqual(self.tick(local="000"), [])
        self.assertEqual(self.tick(local="000", recheck="403 connect=0.001 first_byte=0.003"), [])
        self.assertIn("keeping connections", (self.support / "watchdog.log").read_text())
        for _ in range(2): self.assertEqual(self.tick(local="000"), [])
        self.assertIn(".panel", self.tick(local="000")[0])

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

    @unittest.skipUnless(sys.platform == "darwin", "uses macOS plutil")
    def test_only_quick_tunnel_tracks_the_new_banner(self):
        agents = pathlib.Path(self.env["HOME"]) / "Library/LaunchAgents"
        agents.mkdir()
        panel = agents / "local.remotescreencustom.panel.plist"
        tunnel = agents / "local.remotescreencustom.tunnel.plist"
        settings = {"RS_PORT": "8791", "RS_DISPLAY_MODE": "2048x1280", "RS_ORIGIN": "https://example.invalid"}
        panel.write_bytes(plistlib.dumps({"EnvironmentVariables": settings}))
        args = ["cloudflared", "tunnel", "--no-autoupdate", "--config"]
        tunnel.write_bytes(plistlib.dumps({"ProgramArguments": args}))
        log = self.support / "tunnel.log"
        banner = "2026-01-01T00:00:00Z INF |  https://new-one.trycloudflare.com   |\n"
        log.write_text(banner)
        self.assertEqual(self.tick(), [])  # Named tunnels ignore even a valid banner.
        args[-1] = "--url"
        tunnel.write_bytes(plistlib.dumps({"ProgramArguments": args}))
        noise = "2026-01-01T00:00:01Z ERR request https://bogus.trycloudflare.com\n"
        log.write_text(noise)
        self.assertEqual(self.tick(), [])
        log.write_text(banner.replace("new-one", "previous") + banner + noise)
        calls = self.tick()
        self.assertEqual(len(calls), 2)
        self.assertTrue(calls[0].startswith("bootout gui/"))
        self.assertTrue(calls[1].startswith("bootstrap gui/"))
        settings["RS_ORIGIN"] = "https://new-one.trycloudflare.com"
        self.assertEqual(plistlib.loads(panel.read_bytes())["EnvironmentVariables"], settings)
        for name in ("origin", "public-url"):
            self.assertEqual((self.support / name).read_text().strip(), settings["RS_ORIGIN"])
        self.assertEqual(self.tick(), calls)

    def test_corrupt_state_not_executed(self):
        (self.support / "watchdog.state").write_text("bogus 999 0 0\n")
        self.assertEqual(self.tick(public="500"), [])
        self.assertEqual(self.tick(public="500"), [])
        self.assertIn(".tunnel", self.tick(public="500")[0])

if __name__ == "__main__":
    unittest.main()
