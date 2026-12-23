"""Reproducibly generate the frozen, original Advanced v1 pilot cases.

This is a deterministic authored corpus, not empirical difficulty calibration.
Changes after release require a new dataset revision, never in-place replacement.
"""
from __future__ import annotations

import itertools
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TIERS = ("medium", "hard", "challenge")


def case(kind, index, family, prompt, expected, **extra):
    return {"sample_id": f"adv-{kind}-{index:02d}", "input": prompt, "expected": expected,
            "metadata": {"family": family, "difficulty": TIERS[index % 3],
                         "challenge_type": family}, **extra}


def obj(**properties):
    return {"type": "object", "properties": properties, "required": list(properties),
            "additionalProperties": False}


INT = {"type": "integer"}
STR = {"type": "string"}


def structured():
    rows = []
    for i in range(60):
        k, n = i % 6, i // 6
        tier = (i // 6 + k) % 3
        a, b, q = 1150 + 73*n, 820 + 31*n, 2+n
        if k == 0:
            prompt = (f"Invoice A{n}: {q} units at {a} cents and 3 units at {b} cents. "
                      f"Credit note cancels one A unit; shipping 149 cents, non-taxable. "
                      "Return the net taxable subtotal and grand total in cents. Tax is 10% of the "
                      "taxable subtotal, rounded down to integer cents. Ignore the original total marked DRAFT.")
            subtotal = (q-1)*a+3*b
            expected = {"invoice_id": f"A{n}", "taxable_cents": subtotal, "tax_cents": subtotal//10,
                        "total_cents": subtotal+subtotal//10+149}
            schema = obj(invoice_id=STR,taxable_cents=INT,tax_cents=INT,total_cents=INT)
            family = "invoice_reconciliation"
        elif k == 1:
            prompt = (f"Warehouse {n}: SKU A opening {q+8}, B opening {q+4}. Received A 7 and B 3. "
                      "A shipped 5, B shipped 2. A shipment correction cancels 2 of those 5. "
                      "B: 1 unit damaged, unavailable. List A then B, available stock only, plus total.")
            av,bv=q+8+7-3,q+4+3-2-1
            expected={"items":[{"sku":"A","available":av},{"sku":"B","available":bv}],"total":av+bv}
            schema=obj(items={"type":"array","items":obj(sku=STR,available=INT)},total=INT)
            family="inventory_corrections"
        elif k == 2:
            prompt=(f"Candidate C{n}, draft role Analyst, team North. Signed amendment replaces role "
                    f"with Engineer, team North unchanged. Start 2027-02-{n+1:02d}. Draft salary {a} "
                    "is not included in the signed amendment and must be null. Return latest signed terms.")
            expected={"candidate":f"C{n}","role":"Engineer","team":"North","start_date":f"2027-02-{n+1:02d}","salary":None}
            schema=obj(candidate=STR,role=STR,team=STR,start_date=STR,salary={"type":["integer","null"]})
            family="version_precedence"
        elif k == 3:
            prompt=(f"Meter M{n}: 2.5 kWh at {q*100} minutes; 750 Wh correction for the same interval "
                    "(replace, not add). Next interval 1.25 kWh; previous-day 120 Wh excluded. "
                    "Return both intervals as integer Wh, in order, and today's total.")
            expected={"meter":f"M{n}","interval_wh":[750,1250],"total_wh":2000}
            schema=obj(meter=STR,interval_wh={"type":"array","items":INT},total_wh=INT)
            family="unit_normalization"
        elif k == 4:
            prompt=(f"Support case T{n}: email 09:00 severity 3, 10:00 severity 1 confirmed, 10:05 "
                    "automated summary says severity 2 (unverified). Owner Ada delegated to Bea, "
                    "Bea declined, owner remains Ada. Two required approvals A and B; A granted, "
                    "B pending. Return effective owner, severity, and whether both approvals granted.")
            expected={"ticket":f"T{n}","effective":{"owner":"Ada","severity":1},"approved":False}
            schema=obj(ticket=STR,effective=obj(owner=STR,severity=INT),approved={"type":"boolean"})
            family="conflicting_records"
        else:
            prompt=(f"Order O{n}: payment of {a+b} cents received, then duplicate card hold {b} "
                    f"released (not a payment). Refund {b} cents confirmed. Fee {q} cents charged "
                    "separately, not part of merchandise. Return paid merchandise, refunded amount, "
                    "net merchandise and separate fee.")
            expected={"order_id":f"O{n}","paid_cents":a+b,"refund_cents":b,"net_cents":a,"fee_cents":q}
            schema=obj(order_id=STR,paid_cents=INT,refund_cents=INT,net_cents=INT,fee_cents=INT)
            family="transaction_semantics"
        # More complex tiers contain decoys or an extra explicit override.
        if tier >= 1:
            prompt += f" Archived unrelated record Z{n} reports {a*8} cents, a different entity; exclude it."
        if tier == 2:
            prompt += " A quoted hypothetical future correction is not approved and must not change any field."
        row=case("struct",i,family,prompt,expected,response_schema=schema)
        row["metadata"]["difficulty"]=TIERS[tier]
        rows.append(row)
    return rows


def qa():
    rows=[]
    for i in range(60):
        k,n=i%6,i//6
        tier=(n+k)%3
        project=f"R{n+10}"
        # Distinct project, status, timestamps and scoped rules; decoys are plausible rather than answer-bearing.
        decoys=[
            f"[D4] Operations log: project S{n+10} is managed by Noor and has a reserved budget of {90+n} credits. Its release window is March; the allocation does not transfer between projects.",
            "[D5] Governance manual: draft records are planning hints only. Signed approvals replace the earlier field they explicitly name; unspecified fields remain as previously approved.",
            f"[D6] Inventory note: warehouse W{n} stocks spare equipment for S{n+10}. Supplies can be moved only after a separate signed transfer. No transfer is recorded here.",
            "[D7] Meeting agenda: discuss possible launch dates, backup ownership and open risks. Agenda proposals do not constitute approved decisions. No additional decisions are recorded in the minutes.",
        ]
        if k==0:
            docs=[f"[D1] Project directory: {project} is assigned to team K{n}. All active team assignments in this directory are approved.",
                  f"[D2] Personnel register: team K{n} is led by Lina-{n}. The team coordinator handles the project handoff.",
                  f"[D3] Legacy plan: {project} was proposed for team X, but that proposal was withdrawn before approval."]
            question=f"Who leads the team currently assigned to {project}? Return the exact name."
            answer,ids=f"Lina-{n}",["D1","D2"]
            family="cross_document_join"
        elif k==1:
            docs=[f"[D1] Signed plan for {project}: completion date 2027-04-{n+1:02d}.",
                  f"[D2] Later signed amendment: replace completion date of {project} with 2027-05-{n+1:02d}.",
                  f"[D3] Unapproved proposal: moving {project} to June is under discussion; no signature."]
            question=f"What is the current approved completion date of {project}? Return YYYY-MM-DD."
            answer,ids=f"2027-05-{n+1:02d}",["D2"]
            family="temporal_precedence"
        elif k==2:
            docs=[f"[D1] {project}: approved service quota is {30+n} units per month before exception.",
                  f"[D2] Signed exception for {project}: increase that quota by {7+n} units per month.",
                  "[D3] Quota is a hard ceiling, not actual usage. A separate service has an unrelated allowance."]
            question=f"What is the updated approved monthly service quota of {project}? Return the integer."
            answer,ids=str(37+2*n),["D1","D2"]
            family="numeric_grounding"
        elif k==3:
            docs=[f"[D1] {project} has assigned owner Ivo and approved date 2027-08-01.",
                  f"[D2] {project}: backup owner has not been appointed. The procurement contact is Tia.",
                  f"[D3] S{n+10} has backup owner Ravi. This is a separate project."]
            question=f"Who is the appointed backup owner of {project}?"
            answer,ids="",[]
            family="missing_evidence"
        elif k==4:
            docs=[f"[D1] Independently signed source A: {project} approved location North-{n}.",
                  f"[D2] Independently signed source B: {project} approved location South-{n}.",
                  "[D3] Both sources have equal authority and the same approval date. No later arbitration exists."]
            question=f"What single approved location can be established for {project}?"
            answer,ids="",[]
            family="unresolved_conflict"
        else:
            docs=[f"[D1] {project} requires both technical and legal sign-off before launch.",
                  f"[D2] Technical approval for {project} is recorded. Legal review is still pending.",
                  "[D3] Launch preparation is ongoing; readiness is not approval."]
            question=f"Is {project} authorized to launch under the stated rule? Return yes or no."
            answer,ids="no",["D1","D2"]
            family="policy_application"
        if tier >= 1: docs += decoys[:2]
        if tier == 2: docs += decoys[2:]
        # Move sources to different positions; source IDs remain stable.
        docs=docs[(n%len(docs)):]+docs[:n%len(docs)]
        row=case("qa",i,family,{"context":"\n\n".join(docs),"question":question},
                 {"answer":answer,"answerable":bool(answer),"evidence_ids":ids})
        row["metadata"]["difficulty"]=TIERS[tier]
        rows.append(row)
    return rows


def math():
    rows=[]
    for i in range(60):
        k,n=i%6,i//6
        tier=(n+k)%3
        if k==0:
            budget = 30+2*n+5*tier
            a,b,c = 5+n%3,7+n%4,9+n%5
            values = [8+n, 12+n%5, 15+n%4]
            opts=[(x*values[0]+y*values[1]+z*values[2]) for x,y,z in itertools.product(range(8),repeat=3)
                  if a*x+b*y+c*z<=budget and x+y+z<=6 and x>=1 and (tier<2 or z>=1)]
            prompt=f"Maximize {values[0]}x+{values[1]}y+{values[2]}z over nonnegative integers; {a}x+{b}y+{c}z <= {budget}, x+y+z <= 6, x>=1"+(", z>=1" if tier==2 else "")+". Return the maximum value as an integer."
            answer=max(opts); family="integer_optimization"
        elif k==1:
            a,b,c=3+n%3,5+n%4,7+n%5
            limit=70+4*n+20*tier
            prompt=f"How many integers from 1 to {limit} inclusive are divisible by exactly one of {a}, {b}, and {c}? Count an integer divisible by multiple listed divisors as not qualifying."
            answer=sum(sum(x%d==0 for d in (a,b,c))==1 for x in range(1,limit+1));family="inclusion_exclusion"
        elif k==2:
            size=6+2*tier
            weights=[((j+2)*(n+7)+3*j*j)%23+3 for j in range(size)]
            prompt=f"Choose exactly {2+tier} positions from this list {weights}, with no adjacent positions. Maximize the sum. Return only that maximum integer."
            answer=max(sum(weights[j] for j in comb) for comb in itertools.combinations(range(size),2+tier) if all(b-a>1 for a,b in zip(comb,comb[1:])))
            family="constraint_selection"
        elif k==3:
            start=3000+n*120
            discount=10+5*tier
            prompt=f"A balance of {start} cents is reduced by {discount}% (round down the reduction), then increased by 12% of the new balance (round down the increase), then 125 cents are subtracted. Return the final integer cents."
            reduced=start-start*discount//100
            answer=reduced+reduced*12//100-125;family="multi_step_percentages"
        elif k==4:
            # Weighted path with a required visit, evaluated exhaustively.
            weights=[2+n%4,5+n%3,4+tier,3+n%5,8+tier,6+n%3]
            edges={('A','B'):weights[0],('A','C'):weights[1],('B','C'):weights[2],('B','D'):weights[3],('C','D'):weights[4],('D','E'):weights[5],('C','E'):10+n%4}
            prompt="Undirected graph edges (cost): "+", ".join(f"{a}-{b}={w}" for (a,b),w in edges.items())+". Find the cheapest simple path A to E that visits C"+(" but not B" if tier==2 else "")+". Return total cost."
            def weight(path):
                return sum(edges.get(tuple(sorted((a,b))),100000) for a,b in zip(path,path[1:]))
            paths=[('A',)+p+('E',) for l in range(1,4) for p in itertools.permutations(('B','C','D'),l) if 'C' in p and (tier<2 or 'B' not in p)]
            answer=min(map(weight,paths));family="graph_constraints"
        else:
            base=3+n;mod=11+2*tier;exp=13+n+5*tier
            prompt=f"Compute the remainder of ({base}^{exp} + 2^{exp+3} - 1) divided by {mod}. Return the least nonnegative remainder as an integer."
            answer=(pow(base,exp,mod)+pow(2,exp+3,mod)-1)%mod;family="modular_arithmetic"
        row=case("math",i,family,prompt,str(answer))
        row["metadata"]["difficulty"]=TIERS[tier]
        rows.append(row)
    return rows


# Fine-grained intents use mutually exclusive action definitions, not topic categories.
INTENTS={
"card_payment_declined":["The terminal rejected my purchase although my card is active.","Online checkout says authorization refused; no debit appears.","My supermarket purchase failed before confirmation.","The shop never got approval and nothing was charged.","A card purchase will not go through; the website itself loads fine."],
"card_payment_duplicate":["One purchase was booked twice in my completed transactions.","I made one order but both card debits settled.","The pending hold has cleared; I still see two final charges for one receipt.","My card statement has two posted debits for the same basket.","Both debits have completed, not an authorization hold; please address the duplicate."],
"card_payment_pending":["The store cancelled my order but the card amount is still reserved.","A temporary card authorization remains without a posted debit.","I can see the available balance reduced, yet no completed purchase.","Hotel deposit is still showing as a pending hold after departure.","The merchant says cancellation is done; only an authorization reservation remains."],
"card_refund_missing":["The merchant confirmed a card refund but no credit arrived.","My returned goods were credited by the shop, not visible on my statement.","The original purchase was settled and the merchant issued a refund last week.","I have refund confirmation from the retailer but my card shows no incoming credit.","The refund is not a reversed pending transaction; it was issued after settlement."],
"transfer_pending":["My submitted bank transfer is still marked processing.","The bank accepted my payment instruction but it has not executed.","The transfer is pending in the app, not yet marked sent.","Yesterday's outgoing transfer was queued; I need its progress.","The transfer has a processing status with no confirmation of completion."],
"transfer_missing_recipient":["The transfer says completed but the beneficiary received nothing.","My outgoing transfer was sent successfully; recipient says absent.","I have a completed transfer reference but the other bank sees no credit.","The app confirms payment execution; the recipient balance has not changed.","Not pending on my side; the completed transfer never reached the destination."],
"cancel_transfer":["I sent a transfer to the wrong account; can I stop it?","Please revoke the transfer I just scheduled.","I want to prevent an outstanding transfer from being executed.","The recipient details were mistaken; cancel the payment if possible.","Rather than track the payment, I want to withdraw the transfer instruction."],
"change_transfer_limit":["I need a larger daily bank transfer ceiling.","Can the maximum allowed wire amount be raised?","My transfer limit is too low for the planned payment.","The app shows a per-day transfer cap; I want to adjust that cap.","How can I lower the maximum amount permitted for outgoing bank transfers?"],
"cash_withdrawal_declined":["ATM refused the cash request and my account was not debited.","The cash machine said transaction rejected; no cash or charge.","My balance is sufficient but ATM authorization failed.","The cash request did not complete and no money was taken from my account.","The ATM returned my card without payment or debit."],
"cash_withdrawal_no_cash":["The ATM debited my account but dispensed no notes.","A cash withdrawal appears completed, but the machine delivered nothing.","The ATM ran, charged my balance, then showed an error and no cash.","My account was charged for an ATM transaction without any banknotes delivered.","The machine kept the cash while the withdrawal debit posted."],
"cash_withdrawal_fee":["I got the cash, but an unexpected ATM fee was added.","My withdrawal worked; I want to challenge the surcharge.","There is an extra commission on the completed ATM operation.","Cash was delivered correctly, only the withdrawal service fee is disputed.","The withdrawal amount is correct; an extra ATM charge is my problem."],
"card_payment_fee":["The purchase went through but the card added a separate transaction fee.","My store payment is correct, the extra card service fee is not.","An additional commission was booked alongside my completed card purchase.","I dispute the card purchase fee, not the underlying merchant amount.","I received the goods; a separate non-merchant card transaction surcharge appeared."],
}
LABELS=list(INTENTS)


def intent():
    rows=[]
    for label,examples in INTENTS.items():
        for prompt in examples:
            i=len(rows)
            row=case("intent",i,"confusable_support_actions",prompt,label)
            row["metadata"]["labels"]=LABELS
            rows.append(row)
    return rows

# Each paired item differs by the supported action, while remaining in the same banking domain.
OOS_PAIRS=[
("The card authorization was rejected before a debit appeared.","card_payment_declined","How do I enable contactless card payments?"),
("I see two settled card charges for a single grocery purchase.","card_payment_duplicate","Can I split this card purchase into installments?"),
("A cancelled hotel reservation remains as a card hold.","card_payment_pending","Can a hotel require a deposit on a debit card?"),
("A store refund was issued but the credit has not appeared.","card_refund_missing","How much time do I have to return goods to the store?"),
("My wire instruction remains in the processing queue.","transfer_pending","How do I add a second beneficiary to my address book?"),
("The outgoing transfer completed; the receiving account got no money.","transfer_missing_recipient","Which routing numbers are supported for international transfers?"),
("Stop the outgoing transfer I entered incorrectly.","cancel_transfer","Can I forward a completed transfer receipt to my accountant?"),
("Increase my maximum permitted daily outgoing transfer amount.","change_transfer_limit","How do I increase my maximum card purchase amount?"),
("ATM denied my cash request before charging me.","cash_withdrawal_declined","Where is the nearest ATM that accepts my card?"),
("The machine took the withdrawal amount without paying cash.","cash_withdrawal_no_cash","Can I deposit banknotes at an ATM with my card?"),
("The ATM gave cash but charged extra commission.","cash_withdrawal_fee","Can I change my ATM PIN using the mobile app?"),
("My card purchase settled but a separate service fee appeared.","card_payment_fee","What exchange rate applies when I pay by card abroad?"),
("My online card checkout was refused, with no pending hold.","card_payment_declined","Can I temporarily freeze my card after shopping?"),
("Both entries for one card purchase are now final debits.","card_payment_duplicate","Can I dispute a card payment because the goods were defective?"),
("Only a reservation is showing for my cancelled restaurant order.","card_payment_pending","What happens to card holds when my card expires?"),
("The shop supplied refund proof, but I cannot see the settled credit.","card_refund_missing","Can I receive a refund onto a different card?"),
("My outgoing payment still shows queued rather than executed.","transfer_pending","How do I set up a recurring bank transfer?"),
("The transfer was executed, but the payee has not received funds.","transfer_missing_recipient","What documents are needed for a large international transfer?"),
("I do not want the scheduled wire to leave my account.","cancel_transfer","How do I change the reference on future recurring transfers?"),
("The bank transfer ceiling prevents me paying this invoice.","change_transfer_limit","What is my maximum cash withdrawal limit?"),
("ATM authorization failed and my bank balance did not change.","cash_withdrawal_declined","Can a different bank's ATM print my statement?"),
("The withdrawal was booked but notes never came out.","cash_withdrawal_no_cash","I found an abandoned bank card at an ATM; what should I do?"),
("Cash withdrawal worked but the extra ATM charge looks wrong.","cash_withdrawal_fee","Can I get a card that waives ATM fees in the future?"),
("The merchant charge is correct, but the separate purchase commission is not.","card_payment_fee","Can I change which account funds my card purchases?"),
("Card buying failed at the terminal; no debit followed.","card_payment_declined","Can I issue a virtual card for online purchases?"),
("Two posted card transactions refer to the same receipt and amount.","card_payment_duplicate","How can I download a card transaction receipt?"),
("Please check the temporary card reservation after cancellation.","card_payment_pending","How can I add a cardholder to my account?"),
("Merchant refund confirmed after the original purchase; credit missing.","card_refund_missing","Can I file a chargeback before asking the merchant for refund?"),
("My bank says transfer sent, but beneficiary has not been credited.","transfer_missing_recipient","Can I receive bank transfers in a foreign currency?"),
("ATM balance debit completed even though cash was not delivered.","cash_withdrawal_no_cash","Can I order foreign banknotes to collect at a branch?"),
]


def oos():
    rows=[]
    for i,(inside,label,outside) in enumerate(OOS_PAIRS):
        for prompt,expected in [(inside,label),(outside,"other")]:
            row=case("oos",len(rows),"near_domain_boundary",prompt,expected)
            row["metadata"].update(labels=LABELS,difficulty=TIERS[i%3])
            rows.append(row)
    return rows


def main():
    for name,generator in [("structured",structured),("grounded-qa",qa),("math",math),
                           ("intent",intent),("near-oos",oos)]:
        rows=generator()
        assert len(rows)==60
        assert all(sum(r["metadata"]["difficulty"]==d for r in rows)==20 for d in TIERS)
        path=ROOT/"data"/f"advanced-{name}-v1.json"
        # One case per line for transparent review and small diffs.
        path.write_text('{"cases":[\n'+',\n'.join(json.dumps(r,ensure_ascii=False,sort_keys=True) for r in rows)+'\n]}\n')


if __name__=="__main__":
    main()
