import io
import unittest

import stream_probe as probe


class StreamingProbeTest(unittest.TestCase):
    def test_usage_and_content_are_distinct_from_native_tokens(self):
        raw = io.BytesIO(
            b'data: {"choices":[{"delta":{"reasoning":"private reasoning"}}]}\n\n'
            b'data: {"choices":[{"delta":{"content":"private content"}}]}\n\n'
            b'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":9}}\n\n'
            b'data: [DONE]\n\n'
        )
        times = iter(i * 0.1 for i in range(100))
        result = probe.consume(raw, start=0, clock=lambda: next(times))
        self.assertLess(result["first_reasoning_s"], result["first_content_s"])
        self.assertEqual(result["completion_tokens"], 9)
        self.assertIsNone(result["ttft_token_s"])
        self.assertIsNone(result["native_decode_tps"])
        self.assertNotIn("private", str(result))

    def test_truncated_stream_fails(self):
        with self.assertRaisesRegex(ValueError, "terminal marker"):
            probe.consume(io.BytesIO(b'data: {"choices":[]}\n'), start=0, clock=lambda: 0.1)

    def test_missing_usage_is_unavailable(self):
        result = probe.consume(io.BytesIO(b"data: [DONE]\n\n"), start=0, clock=lambda: 0.1)
        self.assertIsNone(result["completion_tokens"])
        self.assertIsNone(result["first_content_s"])

    def test_memory_refusal_stops_stream(self):
        def guard():
            raise RuntimeError("guard refused")
        with self.assertRaisesRegex(RuntimeError, "guard refused"):
            probe.consume(io.BytesIO(b"data: [DONE]\n\n"), start=0, clock=lambda: 1, guard=guard)
