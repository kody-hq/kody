------------------------------ MODULE WorkflowCancel ------------------------------
(* package-workflows.ts cancellation reads a projection and awaits the
   RunLog upsert. A completion or error can win that interval, even at
   an identical timestamp. Authoritative completion may still replace a
   local cancellation. *)
CONSTANTS GuardProjection
VARIABLES status, probe, outcome
vars == <<status, probe, outcome>>
Init == /\ status = "running" /\ probe = "idle" /\ outcome = "unknown"
Probe == /\ probe = "idle" /\ status = "running" /\ probe' = "active"
         /\ UNCHANGED <<status, outcome>>
Finish == /\ outcome = "unknown" /\ outcome' \in {"complete","errored","terminated"}
          /\ status' = outcome' /\ UNCHANGED probe
Cancel == /\ probe = "active" /\ probe' = "done"
          /\ status' = IF GuardProjection /\ status # "running" THEN status ELSE "cancelled"
          /\ UNCHANGED outcome
Next == Probe \/ Finish \/ Cancel
Spec == Init /\ [][Next]_vars
TypeOK == /\ status \in {"running","cancelled","complete","errored","terminated"}
          /\ outcome \in {"unknown","complete","errored","terminated"}
          /\ probe \in {"idle","active","done"}
FinishWins == outcome # "unknown" => status = outcome
=============================================================================
