------------------------------ MODULE ProcessGroup ------------------------------
(* HostCommands.kill and killAll. A POSIX descendant ignores TERM and
   closed its inherited pipes. The parent can Close before grace expires.
   Model a surviving group, no PID reuse, and effective SIGKILL. *)
CONSTANTS KeepTimer, HoldSlot, StopOnShutdown
VARIABLES leader, child, timer, slot, shutdown
vars == <<leader,child,timer,slot,shutdown>>
Init == /\ leader = TRUE /\ child = TRUE /\ timer = TRUE
        /\ slot = TRUE /\ shutdown = FALSE
Close == /\ leader /\ leader' = FALSE
         /\ timer' = (timer /\ KeepTimer)
         /\ slot' = (child /\ HoldSlot)
         /\ UNCHANGED <<child,shutdown>>
Force == /\ timer /\ ~shutdown /\ timer' = FALSE
         /\ child' = FALSE /\ slot' = leader
         /\ UNCHANGED <<leader,shutdown>>
Shutdown == /\ ~shutdown /\ shutdown' = TRUE
            /\ child' = (child /\ ~leader /\ ~StopOnShutdown)
            /\ timer' = FALSE /\ slot' = (leader \/ child')
            /\ UNCHANGED leader
Next == Close \/ Force \/ Shutdown
Spec == Init /\ [][Next]_vars /\ WF_vars(Close) /\ WF_vars(Force)
TypeOK == /\ leader \in BOOLEAN /\ child \in BOOLEAN /\ timer \in BOOLEAN
          /\ slot \in BOOLEAN /\ shutdown \in BOOLEAN
CanEscalate == (child /\ ~shutdown) => timer
CountSurvivor == child => slot
NoOrphan == shutdown => ~child
Drained == <>~slot
=============================================================================
