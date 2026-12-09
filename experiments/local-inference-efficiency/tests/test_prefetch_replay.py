import unittest
from prefetch_replay import replay, Predictor

B=[{"bank":0,"experts":8,"layers":[0,1],"expert_payload_bytes":1024}]
def row(l,e):return {"bank":0,"layer":l,"experts":[e]}

class PrefetchReplayTests(unittest.TestCase):
    def test_causal_predictions_and_no_cache_pollution(self):
        rows=[row(0,0),row(1,1)]*12
        a=replay(rows,B,{0:1},staging_bytes=0,max_experts=1,train_records=8)
        b=replay(rows,B,{0:1},staging_bytes=1024,max_experts=1,train_records=8)
        self.assertEqual((a["hits"],a["misses"]),(b["hits"],b["misses"]))
        self.assertGreater(b["prefetch_used_bytes"],0)
        self.assertLess(b["blocking_miss_payload_bytes"],a["blocking_miss_payload_bytes"])
        self.assertEqual(b["max_staging_payload_bytes"],1024)
        self.assertEqual(b["prefetch_issued_bytes"],b["prefetch_used_bytes"]+b["prefetch_wasted_bytes"])

    def test_wrong_predictions_cost_extra_payload(self):
        rows=[row(0,0),row(1,1)]*5+[row(0,7),row(1,6)]*3
        b=replay(rows,B,{0:1},staging_bytes=2048,max_experts=2,train_records=10)
        self.assertGreater(b["prefetch_wasted_bytes"],0)
        self.assertEqual(b["total_logical_read_payload_bytes"],b["demand_payload_bytes"]+b["prefetch_wasted_bytes"])

    def test_no_future_observation_in_prediction(self):
        p=Predictor()
        self.assertEqual(p.predict(),(None,[]))
        p.observe((0,0),{(0,1)})
        self.assertEqual(p.predict(),(None,[]))
        p.observe((0,1),{(1,2)})
        p.observe((0,0),{(0,3)})
        self.assertEqual(p.predict(),((0,1),[(1,2)]))

    def test_staging_budget_and_atomic_refusal(self):
        rows=[row(0,0),row(1,1)]*4
        b=replay(rows,B,{0:1},staging_bytes=100,max_experts=4,train_records=4)
        self.assertEqual(b["prefetch_issued_bytes"],0)
        rows.append({"bank":0,"layer":0,"experts":[0,1]})
        self.assertEqual(replay(rows,B,{0:1},staging_bytes=1024,max_experts=1,train_records=4)["status"],"infeasible")
