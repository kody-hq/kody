------------------------------ MODULE JobSnapshot ------------------------------
(* readOrgTransferJobFence and planWithFingerprint. One overlapping
   transfer moves a job temporarily and then rolls back. The new plan
   can observe the missing job in the separate Jobs database. The
   APP_DB cutover must recheck both active and finished transfers. *)
CONSTANTS CheckPending, CheckSettled
VARIABLES phase, other, observed, includes
vars == <<phase,other,observed,includes>>
Init == /\ phase = "start" /\ other = "idle"
        /\ observed = FALSE /\ includes = FALSE
Move == /\ other = "idle" /\ phase # "applied"
        /\ other' = "pending"
        /\ UNCHANGED <<phase,observed,includes>>
Return == /\ other = "pending" /\ other' = "settled"
          /\ UNCHANGED <<phase,observed,includes>>
Begin == /\ phase = "start" /\ other # "pending"
         /\ observed' = (other = "settled") /\ phase' = "read"
         /\ UNCHANGED <<other,includes>>
Snapshot == /\ phase = "read" /\ includes' = (other # "pending")
            /\ phase' = "plan" /\ UNCHANGED <<other,observed>>
Commit == /\ phase = "plan"
          /\ phase' = IF (CheckPending /\ other = "pending") \/
                        (CheckSettled /\ (observed # (other = "settled")))
                        THEN "retry" ELSE "applied"
          /\ UNCHANGED <<other,observed,includes>>
Next == Move \/ Return \/ Begin \/ Snapshot \/ Commit
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"start","read","plan","applied","retry"}
          /\ other \in {"idle","pending","settled"}
          /\ includes \in BOOLEAN /\ observed \in BOOLEAN
MoveTogether == phase = "applied" => includes
Decision == <>(phase \in {"applied","retry"})
=============================================================================
