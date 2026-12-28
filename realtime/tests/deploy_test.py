"""Inject failures at every publish boundary without accessing the real app."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "service"))
from deploy import FILES, publish


class DeployTest(unittest.TestCase):
    def exercise(self, update, failure):
        with tempfile.TemporaryDirectory() as home:
            stage = Path(home) / "New Build"
            support = Path(home) / "Application Support"
            app = Path(home) / "Remote Screen.app"
            (stage / "bin").mkdir(parents=True)
            (support / "bin").mkdir(parents=True)
            (stage / app.name).mkdir()
            (stage / app.name / "Panel").write_text("new")
            if update:
                app.mkdir()
                (app / "Panel").write_text("old")
            for name in FILES:
                (stage / name).write_text("new")
                if update:
                    (support / name).write_text("old")
            original = os.replace
            count = 0

            def replace(src, dest):
                nonlocal count
                count += 1
                if count == failure:
                    raise OSError("simulated I/O failure")
                original(src, dest)

            with patch("deploy.os.replace", replace):
                if failure:
                    with self.assertRaisesRegex(OSError, "simulated"):
                        publish(stage, support, app)
                else:
                    publish(stage, support, app)
            for file in [support / name for name in FILES] + [app / "Panel"]:
                if failure and not update:
                    self.assertFalse(file.exists())
                else:
                    self.assertEqual(file.read_text(), "old" if failure else "new")

    def test_fresh_and_upgrade(self):
        for update in (True, False):
            for failure in range(len(FILES) + 2 + int(update)):
                with self.subTest(update=update, failure=failure):
                    self.exercise(update, failure)


if __name__ == "__main__":
    unittest.main()
