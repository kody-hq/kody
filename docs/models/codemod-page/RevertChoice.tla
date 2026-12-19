------------------------------ MODULE RevertChoice ------------------------------
(* processRevertStep. An operator resumes a stopped revert with P
   excluded. The cursor may replay a page where P was already handled.
   The existing item takes precedence over newly widened exclusions. *)
EXTENDS Naturals
CONSTANTS CheckExclusions, ReplayFirst
VARIABLES phase, existing, result, starts
vars == <<phase,existing,result,starts>>
Init == /\ phase = "stopped" /\ existing \in {"none","recorded"}
        /\ result = "none" /\ starts = 0
Resume == /\ phase = "stopped" /\ phase' = "resumed"
          /\ UNCHANGED <<existing,result,starts>>
Page == /\ phase = "resumed" /\ phase' = "done"
        /\ result' = IF ReplayFirst /\ existing = "recorded" THEN "recorded"
                     ELSE IF CheckExclusions THEN "manual" ELSE "reverted"
        /\ starts' = IF result' = "reverted" THEN 1 ELSE 0
        /\ UNCHANGED existing
Next == Resume \/ Page
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"stopped","resumed","done"}
          /\ existing \in {"none","recorded"} /\ starts \in 0..1
          /\ result \in {"none","recorded","manual","reverted"}
RespectExclusion == starts = 0
KeepEarlierItem == (phase = "done" /\ existing = "recorded") => result = existing
RecordExclusion == (phase = "done" /\ existing = "none") => result = "manual"
=============================================================================
