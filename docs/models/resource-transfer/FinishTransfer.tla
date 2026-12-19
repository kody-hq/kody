------------------------------ MODULE FinishTransfer ------------------------------
(* finishStorage is downstream of the durable transfer decision. Bound
   cleanup to two pages and one exhausted step. finishApply is the only
   handoff to release reconciliation. sweepOrgTransferStaging has time
   to run before the original expiration date. *)
CONSTANTS ContinueAfterFailure, Warn, SweepAborts
VARIABLES pc, committed, pending, warned, reconciled
vars == <<pc,committed,pending,warned,reconciled>>
Init == /\ pc = "first" /\ committed \in BOOLEAN /\ pending = {"first","second"}
        /\ warned = FALSE /\ reconciled = FALSE
First == /\ pc = "first"
         /\ pc' = IF committed /\ ~ContinueAfterFailure THEN "error" ELSE "later"
         /\ warned' = (committed /\ Warn)
         /\ UNCHANGED <<committed,pending,reconciled>>
Later == /\ pc = "later" /\ pc' = "finish"
         /\ pending' = pending \ {"second"}
         /\ UNCHANGED <<committed,warned,reconciled>>
Finish == /\ pc = "finish" /\ pc' = "returned" /\ reconciled' = committed
          /\ UNCHANGED <<committed,pending,warned>>
Janitor == /\ pc \in {"returned","error"} /\ pending # {} /\ (committed \/ SweepAborts)
           /\ pending' = {} /\ UNCHANGED <<pc,committed,warned,reconciled>>
Next == First \/ Later \/ Finish \/ Janitor
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ pc \in {"first","later","finish","error","returned"}
          /\ committed \in BOOLEAN /\ pending \subseteq {"first","second"}
          /\ warned \in BOOLEAN /\ reconciled \in BOOLEAN
ReturnDurable == committed => (pc # "error" /\ (pc = "returned" => reconciled))
ExplainDelay == (committed /\ pc = "returned") => warned
Drain == <>(pc = "returned" /\ pending = {})
=============================================================================
