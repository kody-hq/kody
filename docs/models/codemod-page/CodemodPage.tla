------------------------------ MODULE CodemodPage ------------------------------
(* savePackageCodemodRunStep and updatePackageCodemodRunStatus. A page
   reads status and heartbeat at t=0. An operator may stop and resume a
   run in the same millisecond, with identical filters. *)
EXTENDS Naturals
CONSTANTS CompareRevision, AdvanceHeartbeat
VARIABLES status, revision, operator, pending
vars == <<status, revision, operator, pending>>
Init == /\ status = "running" /\ revision = 0
        /\ operator = "idle" /\ pending = TRUE
Beat == IF AdvanceHeartbeat THEN revision + 1 ELSE 0
Stop == /\ status = "running" /\ operator = "idle"
        /\ status' = "abandoned" /\ revision' = Beat
        /\ operator' = "stopped" /\ UNCHANGED pending
Resume == /\ status = "abandoned" /\ operator = "stopped"
          /\ status' = "running" /\ revision' = Beat
          /\ operator' = "resumed" /\ UNCHANGED pending
Finish == /\ pending /\ pending' = FALSE
          /\ IF status = "running" /\ (~CompareRevision \/ revision = 0)
             THEN /\ status' = "completed" /\ revision' = Beat
             ELSE UNCHANGED <<status, revision>>
          /\ UNCHANGED operator
Next == Stop \/ Resume \/ Finish
Spec == Init /\ [][Next]_vars
TypeOK == /\ status \in {"running","abandoned","completed"}
          /\ operator \in {"idle","stopped","resumed"}
          /\ revision \in 0..3 /\ pending \in BOOLEAN
FreshPage == operator = "resumed" => status # "completed"
=============================================================================
