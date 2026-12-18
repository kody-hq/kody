------------------------------ MODULE SlotTransfer ------------------------------
(* transferJobRowsOwner, claimJobRow and owner-scoped RunLog. The first
   invocation finished before its claim could be finalized. A multi-user
   retry that has already run for one user has the same replay hazard.
   The occurrence can still be recovered by the source scheduler. *)
EXTENDS Naturals
CONSTANTS KeepDueClaim, KeepRetry, CheckAtWrite
VARIABLES owner, slot, preflight, executions
vars == <<owner,slot,preflight,executions>>
Init == /\ owner = "A"
        /\ slot \in {"claim","retry","off"} /\ preflight = "new"
        /\ executions = IF slot = "off" THEN 0 ELSE 1
CanMove == (slot # "claim" \/ ~KeepDueClaim) /\ (slot # "retry" \/ ~KeepRetry)
Read == /\ preflight = "new"
        /\ preflight' = IF CanMove THEN "ok" ELSE "refused"
        /\ UNCHANGED <<owner,slot,executions>>
(* A new occurrence becomes runnable after the ownership preflight.
   Owner A finishes the first user, then crashes or schedules a retry. *)
Activate == /\ preflight = "ok" /\ slot = "off" /\ slot' \in {"claim","retry"}
            /\ executions' = 1 /\ UNCHANGED <<owner,preflight>>
Move == /\ preflight = "ok" /\ preflight' = "done"
        /\ owner' = IF CanMove \/ ~CheckAtWrite THEN "B" ELSE owner
        /\ UNCHANGED <<slot,executions>>
Retry == /\ slot \in {"claim","retry"} /\ slot' = "settled"
         /\ executions' = IF owner = "A" THEN executions ELSE executions + 1
         /\ UNCHANGED <<owner,preflight>>
Next == Read \/ Activate \/ Move \/ Retry
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ owner \in {"A","B"} /\ slot \in {"claim","retry","off","settled"}
          /\ preflight \in {"new","ok","refused","done"} /\ executions \in 0..2
OncePerUser == executions <= 1
Settles == <>(preflight \in {"done","refused"} /\ slot \in {"settled","off"})
=============================================================================
