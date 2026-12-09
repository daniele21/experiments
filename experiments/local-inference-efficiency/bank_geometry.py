"""Bounded path-free bank geometry telemetry (allocated slot capacity, not parity)."""
import re

PATTERN = re.compile(rb"LAB_MOE_BANK bank=(\d+) layers=(\d+) experts=(\d+) slots=(\d+) planned_bytes=(\d+)$")


class BankGeometry:
    """Parse only complete bounded lines, independent of stderr tail truncation."""
    def __init__(self):
        self.pending = b""
        self.discard = False
        self.rows = {}
        self.invalid = False

    def feed(self, chunk):
        for i, line in enumerate(chunk.split(b"\n")):
            if i:
                self.finish_line()
                self.pending = b""
                self.discard = False
            if not self.discard:
                if len(self.pending) + len(line) > 512:
                    self.pending = b""
                    self.discard = True
                else:
                    self.pending += line

    def finish_line(self):
        if self.discard or b"LAB_MOE_BANK" not in self.pending:
            return
        m = PATTERN.search(self.pending)
        if not m:
            self.invalid = True
            return
        bank,layers,experts,slots,planned = map(int,m.groups())
        if (bank >= 4096 or not 1 <= layers <= 4096 or not 1 <= experts <= 65536
                or not 1 <= slots <= layers*experts or not 1 <= planned <= 2**50
                or bank in self.rows):
            self.invalid = True
            return
        self.rows[bank] = {"bank":bank,"layer_count":layers,"experts":experts,
                           "slots":slots,"planned_bytes":planned}

    def result(self):
        if self.invalid or not self.rows or set(self.rows) != set(range(len(self.rows))):
            return None
        return [self.rows[i] for i in sorted(self.rows)]


def match_trace(banks, geometry):
    """Match MCT1 group ordering and topology, never infer slots from GiB."""
    if geometry is None or len(banks) != len(geometry):
        return None
    joined = []
    for bank, row in zip(banks,geometry):
        if (bank["bank"] != row["bank"] or len(bank["layers"]) != row["layer_count"]
                or bank["experts"] != row["experts"]):
            return None
        joined.append({**row,"expert_payload_bytes":bank["expert_payload_bytes"]})
    return joined
