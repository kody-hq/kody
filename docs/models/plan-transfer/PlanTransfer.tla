-------------------------- MODULE PlanTransfer --------------------------
(* billing/plan-transfer.ts: startPlanTransfer for A -> B and B -> C.
   The unique indexes on source and target each see distinct values.
   Both requests share B, so hasOpenTransfer must exclude the other move
   in either role. Stop at reservation, before either transfer completes. *)
EXTENDS Naturals, FiniteSets
CONSTANT AtomicCheck
Moves == {"AB", "BC"}
VARIABLES pc, reserved
vars == <<pc, reserved>>
Init == /\ pc = [m \in Moves |-> "validate"] /\ reserved = {}
Validate(m) == /\ pc[m] = "validate"
               /\ pc' = [pc EXCEPT ![m] = IF reserved = {} THEN "insert" ELSE "done"]
               /\ UNCHANGED reserved
Insert(m) == /\ pc[m] = "insert"
             /\ pc' = [pc EXCEPT ![m] = "done"]
             /\ reserved' = IF AtomicCheck /\ reserved # {}
                            THEN reserved ELSE reserved \cup {m}
Next == \E m \in Moves : Validate(m) \/ Insert(m)
Spec == Init /\ [][Next]_vars
TypeOK == /\ pc \in [Moves -> {"validate", "insert", "done"}]
          /\ reserved \subseteq Moves
OneTransferPerOrg == Cardinality(reserved) <= 1
========================================================================
