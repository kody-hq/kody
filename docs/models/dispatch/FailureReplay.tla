------------------------------ MODULE FailureReplay ------------------------------
(* #settleQueuedFailure, attachParentRunRecord and jobs outcome writes.
   A pause was recorded locally at time 1. A different job run succeeds
   at 2, possibly before the first RunLog call. Settlement can be delayed
   until time 3, or interrupted after the RunLog write. *)
EXTENDS Naturals
CONSTANTS JoinSettlement, PreserveEnd, FenceFinish, ReuseFinishTime, CheckLatest
VARIABLES parent, recorded, endTime, local, job, stamp, newer
vars == <<parent, recorded, endTime, local, job, stamp, newer>>
Init == /\ parent \in {"late","attached"} /\ recorded = "running" /\ endTime = 0
        /\ local = "pending" /\ job = "empty" /\ stamp = 0 /\ newer = FALSE
Attach == /\ parent = "late" /\ parent' = "attached"
          /\ recorded' = IF JoinSettlement THEN "running" ELSE "generic"
          /\ UNCHANGED <<endTime, local, job, stamp, newer>>
Finish == /\ parent = "attached" /\ recorded = "running"
          /\ recorded' = "paused" /\ local' = "remote"
          /\ endTime' = IF PreserveEnd \/ ~newer THEN 1 ELSE 3
          /\ UNCHANGED <<parent, job, stamp, newer>>
Reset == /\ local = "remote" /\ local' = "retry"
         /\ UNCHANGED <<parent, recorded, endTime, job, stamp, newer>>
Retry == /\ local = "retry" /\ local' = "retried"
         /\ endTime' = IF FenceFinish THEN endTime ELSE 3
         /\ UNCHANGED <<parent, recorded, job, stamp, newer>>
Success == /\ ~newer /\ newer' = TRUE /\ job' = "success" /\ stamp' = 2
           /\ UNCHANGED <<parent, recorded, endTime, local>>
UpdateJob == /\ local \in {"retried","remote"}
             /\ LET at == IF local = "retried" /\ ~ReuseFinishTime THEN 3 ELSE endTime
                IN IF CheckLatest /\ stamp >= at
                   THEN UNCHANGED <<job, stamp>>
                   ELSE /\ job' = "error" /\ stamp' = at
             /\ local' = "done" /\ UNCHANGED <<parent, recorded, endTime, newer>>
Next == Attach \/ Finish \/ Reset \/ Retry \/ Success \/ UpdateJob
Spec == Init /\ [][Next]_vars /\ WF_vars(Attach) /\ WF_vars(Finish) /\ WF_vars(Retry) /\ WF_vars(UpdateJob)
TypeOK == /\ parent \in {"late","attached"} /\ endTime \in 0..3
          /\ recorded \in {"running","paused","generic"}
          /\ local \in {"pending","remote","retry","retried","done"}
          /\ job \in {"empty","success","error"} /\ stamp \in 0..3 /\ newer \in BOOLEAN
OriginalReason == recorded # "generic"
NewerWins == newer => job = "success"
Settled == <>(local = "done")
=============================================================================
