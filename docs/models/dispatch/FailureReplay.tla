------------------------------ MODULE FailureReplay ------------------------------
(* #settleQueuedFailure, attachParentRunRecord and the jobs D1 update.
   A pause failure has been saved. A scheduled parent can attach after a
   reset, and its first finish can commit remotely before the local ack.
   Model an independent newer success both before and after the replay. *)
EXTENDS Naturals
CONSTANTS JoinSettlement, ReuseFinishTime, CheckLatest
VARIABLES parent, recorded, local, job, stamp, newer
vars == <<parent, recorded, local, job, stamp, newer>>
Init == /\ parent \in {"late","attached"} /\ recorded = "running"
        /\ local = "pending" /\ job = "empty" /\ stamp = 0 /\ newer = FALSE
Attach == /\ parent = "late" /\ parent' = "attached"
          /\ recorded' = IF JoinSettlement THEN "running" ELSE "generic"
          /\ UNCHANGED <<local, job, stamp, newer>>
Finish == /\ parent = "attached" /\ recorded = "running"
          /\ recorded' = "paused" /\ local' = "remote"
          /\ UNCHANGED <<parent, job, stamp, newer>>
Reset == /\ local = "remote" /\ local' = "retry"
         /\ UNCHANGED <<parent, recorded, job, stamp, newer>>
Success == /\ recorded = "paused" /\ ~newer /\ newer' = TRUE
           /\ job' = "success" /\ stamp' = 2
           /\ UNCHANGED <<parent, recorded, local>>
UpdateJob == /\ local \in {"retry","remote"}
             /\ LET at == IF local = "retry" /\ ~ReuseFinishTime THEN 3 ELSE 1
                IN IF CheckLatest /\ stamp >= at
                   THEN UNCHANGED <<job, stamp>>
                   ELSE /\ job' = "error" /\ stamp' = at
             /\ local' = "done" /\ UNCHANGED <<parent, recorded, newer>>
Next == Attach \/ Finish \/ Reset \/ Success \/ UpdateJob
Spec == Init /\ [][Next]_vars /\ WF_vars(Attach) /\ WF_vars(Finish) /\ WF_vars(UpdateJob)
TypeOK == /\ parent \in {"late","attached"}
          /\ recorded \in {"running","paused","generic"}
          /\ local \in {"pending","remote","retry","done"}
          /\ job \in {"empty","success","error"} /\ stamp \in 0..3 /\ newer \in BOOLEAN
OriginalReason == recorded # "generic"
NewerWins == newer => job = "success"
Settled == <>(local = "done")
=============================================================================
