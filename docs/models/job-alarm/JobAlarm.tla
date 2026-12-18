------------------------------ MODULE JobAlarm ------------------------------
(* JobManagerBase.syncAlarm serializes getNextRunnableJob and the alarm
   mutation. An empty read started before a new job was committed must not
   erase its earlier wake. A HOST callback can also outlive purgeUser. *)
CONSTANTS SerializeSync, CheckPurge
VARIABLES early, late, job, wake, purged, callback
vars == <<early, late, job, wake, purged, callback>>
Init == /\ early = "reading" /\ late = "idle" /\ job = FALSE
        /\ wake = "none" /\ purged = FALSE /\ callback = "busy"
Add == /\ ~job /\ ~purged /\ job' = TRUE /\ late' = "requested"
       /\ UNCHANGED <<early, wake, purged, callback>>
Read == /\ late = "requested" /\ ~purged
        /\ (~SerializeSync \/ early = "done") /\ late' = "observed"
        /\ UNCHANGED <<early, job, wake, purged, callback>>
DeleteWake == /\ early = "reading" /\ early' = "done"
              /\ wake' = "none"
              /\ UNCHANGED <<late, job, purged, callback>>
SetWake == /\ late = "observed" /\ ~purged /\ late' = "done"
           /\ wake' = "soon" /\ UNCHANGED <<early, job, purged, callback>>
Purge == /\ ~purged /\ early = "done" /\ late \in {"idle","done"}
         /\ purged' = TRUE /\ job' = FALSE /\ wake' = "none"
         /\ UNCHANGED <<early, late, callback>>
HostReply == /\ callback = "busy" /\ callback' = "done"
             /\ wake' = IF (CheckPurge /\ purged) \/ wake = "soon"
                        THEN wake ELSE "retry"
             /\ UNCHANGED <<early, late, job, purged>>
Next == Add \/ Read \/ DeleteWake \/ SetWake \/ Purge \/ HostReply
Spec == Init /\ [][Next]_vars
TypeOK == /\ early \in {"reading","done"}
          /\ late \in {"idle","requested","observed","done"}
          /\ wake \in {"none","soon","retry"}
          /\ callback \in {"busy","done"} /\ job \in BOOLEAN /\ purged \in BOOLEAN
Scheduled == (job /\ late = "done") => wake = "soon"
PurgeSticks == purged => wake = "none"
=============================================================================
