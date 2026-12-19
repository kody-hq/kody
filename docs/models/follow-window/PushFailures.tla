------------------------------ MODULE PushFailures ------------------------------
(* Bound the retry budget to two attempts here, five in the flusher.
   One matching handler may succeed before discovery or a sibling fails.
   The first window has a successor waiting and the second subscriber has
   already settled. The failing attempt can lose its lease once. *)
EXTENDS Naturals
CONSTANTS WaitForAll, RetryFailure, BoundFailures, CheckOwner
VARIABLES stage, attempts, transient, partial, stale, acknowledged, lost
vars == <<stage,attempts,transient,partial,stale,acknowledged,lost>>
Init == /\ stage = "first" /\ attempts = 0 /\ transient \in BOOLEAN
        /\ partial \in BOOLEAN /\ stale = "possible"
        /\ acknowledged = FALSE /\ lost = FALSE
Fail == LET wrong == ~RetryFailure \/ (partial /\ ~WaitForAll)
            exhausted == BoundFailures /\ attempts = 1
        IN /\ stage = "first" /\ (~transient \/ attempts = 0)
           /\ stage' = IF wrong \/ exhausted THEN "next" ELSE stage
           /\ attempts' = IF attempts = 0 THEN 1 ELSE attempts
           /\ acknowledged' = wrong
           /\ lost' = (transient /\ stage' = "next")
           /\ UNCHANGED <<partial,stale,transient>>
Recover == /\ stage = "first" /\ transient /\ attempts = 1
           /\ stage' = "next" /\ acknowledged' = TRUE
           /\ UNCHANGED <<attempts,transient,partial,stale,lost>>
Late == /\ stage = "first" /\ stale = "possible"
        /\ stale' = IF CheckOwner THEN "ignored" ELSE "counted"
        /\ UNCHANGED <<stage,attempts,transient,partial,acknowledged,lost>>
Next == Fail \/ Recover \/ Late
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"first","next"} /\ attempts \in 0..1
          /\ transient \in BOOLEAN /\ partial \in BOOLEAN
          /\ stale \in {"possible","ignored","counted"}
          /\ acknowledged \in BOOLEAN /\ lost \in BOOLEAN
Complete == acknowledged => (transient /\ ~lost)
Owned == stale # "counted"
Progress == <>(stage = "next")
=============================================================================
