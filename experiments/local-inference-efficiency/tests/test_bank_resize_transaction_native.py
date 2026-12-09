from pathlib import Path
import subprocess
import tempfile
import unittest

class NativePrototypeTests(unittest.TestCase):
    def test_native_contract(self):
        root=Path(__file__).resolve().parents[1]/"prototypes"
        with tempfile.TemporaryDirectory() as tmp:
            binary=Path(tmp)/"test"
            subprocess.run(["c++","-std=c++17","-pthread","-Wall","-Wextra","-Werror",
                            str(root/"test_bank_resize_transaction.cpp"),"-o",str(binary)],check=True,timeout=60)
            subprocess.run([str(binary)],check=True,timeout=15)
