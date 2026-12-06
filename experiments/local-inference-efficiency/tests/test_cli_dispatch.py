"""Exercise real CLI dispatch without a model or network."""
import contextlib
import io
import sys
import unittest
from unittest.mock import patch
import lab
import guarded_loader

class CliDispatchTests(unittest.TestCase):
    def test_all_guarded_commands_route_to_supervisor(self):
        for command in lab.GUARDED_COMMANDS:
            with self.subTest(command=command), patch.object(sys,"argv",["lab.py",command,
                "--first-shard","fixture.gguf","--candidate-dir","fixture",
                "--expected-source","a"*40,"--expected-tree","b"*40,
                "--expected-binary-sha256","c"*64,"--confirm-isolated-load-and-rehash",
                "--require-single-runner"]), patch.object(guarded_loader,"run",return_value={"status":"observed"}) as run, patch.object(lab,"run_smoke") as smoke, patch.object(lab,"save",return_value="fixture.json"), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(lab.main(),0)
                self.assertEqual(run.call_args.args[0].command,command)
                smoke.assert_not_called()
