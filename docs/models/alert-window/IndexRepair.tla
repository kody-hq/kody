------------------------------ MODULE IndexRepair ------------------------------
(* refreshPackageOwnerErrorSpikes. Episode write succeeded, the last
   index PUT may have failed. Replaying the same sampled hour must repair
   discoverability without sending or spending a second delivery attempt. *)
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
