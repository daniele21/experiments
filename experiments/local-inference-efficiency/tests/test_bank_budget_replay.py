import unittest
from bank_budget_replay import simulate, allocate, compare_holdout

B=[{"bank":0,"experts":8,"layers":[0],"expert_payload_bytes":10},
   {"bank":1,"experts":8,"layers":[1],"expert_payload_bytes":100}]

def row(b,e):return {"bank":b,"layer":b,"experts":[e],"tokens":1}

class BankBudgetTests(unittest.TestCase):
    def test_equal_hit_rates_different_payload(self):
        r=[row(0,0),row(0,1),row(1,0),row(1,1)]
        out=simulate(r,B,{0:2,1:2},"decay")
        self.assertEqual(out["logical_miss_payload_bytes"],220)
        self.assertEqual(out["payload_budget_bytes"],220)

    def test_allocation_uses_bank_cost_and_cold_holdout(self):
        rows=[row(0,i) for i in [0,1,2,3]*4]+[row(1,i) for i in [0,1]*8]
        result=compare_holdout(rows+rows,B,{0:2,1:2},{0:[1,2,4],1:[1,2]},240,"lru",len(rows))
        self.assertEqual(result["allocation"]["capacities"],{0:4,1:2})
        self.assertLess(result["candidate_holdout"]["logical_miss_payload_bytes"],result["baseline_holdout"]["logical_miss_payload_bytes"])

    def test_atomic_batch_refuses_and_missing_bank_not_silent(self):
        self.assertEqual(simulate([{"bank":0,"layer":0,"experts":[0,1],"tokens":1}],B,{0:1,1:1},"lru")["status"],"infeasible")
        with self.assertRaises(ValueError):allocate([row(0,0)],B,{0:[1],1:[1]},110,"lru")

    def test_holdout_cannot_change_training_choice(self):
        train=[row(0,i) for i in [0,1,2,3]*3]+[row(1,0),row(1,1)]*6
        a=compare_holdout(train+[row(1,7)],B,{0:2,1:2},{0:[1,2,4],1:[1,2]},240,"decay",len(train))
        b=compare_holdout(train+[row(0,7)],B,{0:2,1:2},{0:[1,2,4],1:[1,2]},240,"decay",len(train))
        self.assertEqual(a["allocation"],b["allocation"])
