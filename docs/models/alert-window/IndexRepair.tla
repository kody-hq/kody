------------------------------ MODULE IndexRepair ------------------------------
(* refreshPackageOwnerErrorSpikes. A pending or alerted episode is saved
   but the index PUT may fail. Replay adds the missing member to the next
   index write without another delivery attempt. Assume that write succeeds. *)
EXTENDS Naturals
CONSTANTS Repair, SkipDelivery
VARIABLES queued, indexed, attempts
vars == <<queued,indexed,attempts>>
Init == /\ queued = TRUE /\ indexed \in BOOLEAN /\ attempts = 1
Replay == /\ queued /\ queued' = FALSE
          /\ indexed' = (indexed \/ Repair)
          /\ attempts' = IF SkipDelivery THEN attempts ELSE attempts + 1
Spec == Init /\ [][Replay]_vars /\ WF_vars(Replay)
TypeOK == /\ queued \in BOOLEAN /\ indexed \in BOOLEAN /\ attempts \in 1..2
Discoverable == ~queued => indexed
NoResend == attempts = 1
=============================================================================
