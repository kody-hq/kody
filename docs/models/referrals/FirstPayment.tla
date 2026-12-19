------------------------------ MODULE FirstPayment ------------------------------
(* recordFirstPaidReferralInvoice pins the invoice in the same D1 batch
   as referral_first_paid_at. Stripe lookup for A stalls or fails. B may
   finish before the retry of A. A missing period belongs to A as well. *)
EXTENDS Naturals
CONSTANTS ReserveInBatch, HoldNull
VARIABLES marker, held, period, paid, phase, overtaken
vars == <<marker,held,period,paid,phase,overtaken>>
Init == /\ marker = "none" /\ held = "none" /\ period = 0 /\ paid \in {0,1}
        /\ phase = "start" /\ overtaken = FALSE
ReceiveA == /\ phase = "start" /\ phase' = "lookup" /\ marker' = "A"
            /\ held' = IF ReserveInBatch THEN "A" ELSE "none"
            /\ period' = IF ReserveInBatch THEN paid ELSE 0
            /\ UNCHANGED <<paid,overtaken>>
ReceiveB == /\ phase = "lookup" /\ ~overtaken /\ overtaken' = TRUE
            /\ held' = IF held = "none" THEN "B" ELSE held
            /\ period' = IF held = "none" \/ (~HoldNull /\ period = 0) THEN 2 ELSE period
            /\ UNCHANGED <<marker,paid,phase>>
RetryA == /\ phase = "lookup" /\ phase' = "finish"
          /\ held' = IF held = "none" THEN "A" ELSE held
          /\ period' = IF held = "none" THEN paid ELSE period
          /\ UNCHANGED <<marker,paid,overtaken>>
Next == ReceiveA \/ ReceiveB \/ RetryA
Spec == Init /\ [][Next]_vars
TypeOK == /\ marker \in {"none","A"} /\ held \in {"none","A","B"}
          /\ period \in 0..2 /\ paid \in 0..1 /\ overtaken \in BOOLEAN
          /\ phase \in {"start","lookup","finish"}
OriginalInvoice == held # "none" => held = marker
OriginalPeriod == held = "A" => period = paid
=============================================================================
