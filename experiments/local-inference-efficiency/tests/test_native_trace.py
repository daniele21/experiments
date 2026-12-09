from io import BytesIO
import struct
import unittest

from native_trace import read_trace


def pack(fmt, *args):
    return struct.pack("<" + fmt, *args)


def fixture():
    # Two distinct banks, including layers on the same device.
    h = b"MCT1" + pack("III", 4, 2, 2)
    for layer in (0, 3):
        h += pack("IIII", 0, 8, 1, layer)
        h += pack("ddQQQI", 1.0, 1.0, 100, 200, 16, 2)
        h += pack("QQ", 16, 32)
    return h + pack("iii4i", 0, 2, 4, 1, 2, 1, 5) + pack("iii2i", 3, 2, 2, 1, 2)


class NativeTraceTests(unittest.TestCase):
    def test_import(self):
        banks, rows = read_trace(BytesIO(fixture()))
        self.assertEqual(banks[0]["expert_payload_bytes"], 48)
        self.assertEqual(rows[1], {"bank": 1, "layer": 3, "experts": [1, 2]})
        self.assertEqual(rows[0]["experts"], [1, 2, 1, 5])

    def test_truncated_record(self):
        with self.assertRaises(ValueError):
            read_trace(BytesIO(fixture()[:-1]))

    def test_out_of_range(self):
        with self.assertRaises(ValueError):
            read_trace(BytesIO(fixture()[:-4] + pack("i", 8)))

    def test_wrong_magic(self):
        with self.assertRaises(ValueError):
            read_trace(BytesIO(b"MCT2" + fixture()[4:]))
