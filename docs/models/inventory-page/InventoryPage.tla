------------------------------ MODULE InventoryPage ------------------------------
(* credential-inventory.ts: two ordinary continuations read the same
   cursor. Page L reaches the end and page S stops halfway. An inventory
   can already have been consumed when the slower smaller page commits.
   The D1 batch must guard both the items and the run status. *)
CONSTANTS GuardItems, GuardCursor
VARIABLES pc, cursor, result, observed
Pages == {"S","L"}
vars == <<pc, cursor, result, observed>>
Init == /\ pc = [p \in Pages |-> "reading"] /\ cursor = "start"
        /\ result = "none" /\ observed = FALSE
Read(p) == /\ pc[p] = "reading" /\ cursor = "start"
           /\ pc' = [pc EXCEPT ![p] = "committing"]
           /\ UNCHANGED <<cursor, result, observed>>
Batch(p) == /\ pc[p] = "committing"
            /\ pc' = [pc EXCEPT ![p] = "done"]
            /\ result' = IF GuardItems /\ cursor # "start" THEN result ELSE p
            /\ cursor' = IF GuardCursor /\ cursor # "start" THEN cursor
                         ELSE IF p = "S" THEN "half" ELSE "complete"
            /\ UNCHANGED observed
Consume == /\ cursor = "complete" /\ ~observed /\ observed' = TRUE
           /\ UNCHANGED <<pc, cursor, result>>
Next == Consume \/ (\E p \in Pages : Read(p) \/ Batch(p))
Spec == Init /\ [][Next]_vars
TypeOK == /\ pc \in [Pages -> {"reading","committing","done"}]
          /\ result \in {"none","S","L"} /\ cursor \in {"start","half","complete"}
          /\ observed \in BOOLEAN
ReportConsistent == /\ (observed => cursor = "complete")
                    /\ (cursor = "complete" => result = "L")
=============================================================================
