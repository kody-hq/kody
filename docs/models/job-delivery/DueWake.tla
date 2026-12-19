------------------------------ MODULE DueWake ------------------------------
(* JobManagerBase.syncAlarm after armJobForEnablement returns already_on.
   The same overdue job remains in D1. Repeated RPCs at each half of the
   rearm interval must leave the original due wake intact. An alarm consumed
   during the D1 read is handled separately by its own serialized sync. *)
EXTENDS Naturals
CONSTANT PreserveEarlier
VARIABLES wait, delivered
vars == <<wait,delivered>>
Init == /\ wait = 2 /\ delivered = FALSE
Advance == /\ ~delivered /\ wait > 0
           /\ wait' = wait - 1 /\ UNCHANGED delivered
Retry == /\ ~delivered /\ wait = 1
         /\ wait' = IF PreserveEarlier THEN wait ELSE 2
         /\ UNCHANGED delivered
Fire == /\ wait = 0 /\ ~delivered /\ delivered' = TRUE /\ UNCHANGED wait
Next == Advance \/ Retry \/ Fire
Spec == Init /\ [][Next]_vars /\ WF_vars(Advance) /\ WF_vars(Fire)
TypeOK == /\ wait \in 0..2 /\ delivered \in BOOLEAN
EventuallyRuns == <>delivered
=============================================================================
