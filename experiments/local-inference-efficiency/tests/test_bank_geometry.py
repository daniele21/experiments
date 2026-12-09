import unittest
from io import BytesIO
from bank_geometry import BankGeometry, match_trace
from native_trace import read_trace
from test_native_trace import fixture


def line(i, slots=4):
    return f"LAB_MOE_BANK bank={i} layers=1 experts=8 slots={slots} planned_bytes=1024\n".encode()


class GeometryTests(unittest.TestCase):
    def test_fragmentation_and_tail_independence(self):
        b=BankGeometry()
        data=line(0)+line(1)+b"x"*100000+b"\n"
        for i in range(0,len(data),13):
            b.feed(data[i:i+13])
        banks,_=read_trace(BytesIO(fixture()))
        joined=match_trace(banks,b.result())
        self.assertEqual(len(joined),2)
        self.assertEqual(joined[1]["slots"],4)
        self.assertEqual(joined[0]["expert_payload_bytes"],48)

    def test_duplicate_invalid_gap_and_overflow(self):
        for data in (line(0)+line(0),line(1),line(0,9),line(0,0)):
            b=BankGeometry(); b.feed(data)
            self.assertIsNone(b.result())

    def test_geometry_topology_mismatch(self):
        b=BankGeometry(); b.feed(line(0))
        banks,_=read_trace(BytesIO(fixture()))
        self.assertIsNone(match_trace(banks,b.result()))
