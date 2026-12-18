------------------------------ MODULE RestoreLease ------------------------------
(* claimD1PacedRestoreDrillLease, checkpointD1PacedRestoreDrillSource
   and renewD1PacedRestoreDrillLease. A delayed cron dispatch uses its date
   to select the day. The ownership clock begins at actual execution.
   B may claim an expired lease and release it before A resumes. *)
CONSTANTS ExecutionClock, TokenGuard
VARIABLES owner, expired, elapsed, done, stale, progress
vars == <<owner, expired, elapsed, done, stale, progress>>
Init == /\ owner = "A" /\ expired = ~ExecutionClock /\ elapsed = FALSE
        /\ progress = "old" /\ done = FALSE /\ stale = FALSE
Tick == /\ ~elapsed /\ elapsed' = TRUE /\ expired' = TRUE
        /\ UNCHANGED <<owner, progress, done, stale>>
Take == /\ owner = "A" /\ expired /\ owner' = "B"
        /\ UNCHANGED <<expired, elapsed, progress, done, stale>>
Advance == /\ owner = "B" /\ progress # "new"
           /\ progress' = "new"
           /\ UNCHANGED <<owner, expired, elapsed, done, stale>>
Release == /\ owner = "B" /\ progress = "new" /\ owner' = "none"
           /\ UNCHANGED <<expired, elapsed, progress, done, stale>>
FinishOld == /\ ~done /\ done' = TRUE
             /\ stale' = (~TokenGuard /\ owner # "A")
             /\ progress' = IF ~TokenGuard \/ owner = "A" THEN "old" ELSE progress
             /\ UNCHANGED <<owner, expired, elapsed>>
Next == Tick \/ Take \/ Advance \/ Release \/ FinishOld
Spec == Init /\ [][Next]_vars
TypeOK == /\ owner \in {"A","B","none"} /\ progress \in {"old","new"}
          /\ expired \in BOOLEAN /\ elapsed \in BOOLEAN
          /\ done \in BOOLEAN /\ stale \in BOOLEAN
FullLease == ~elapsed => owner = "A"
OwnerWrites == ~stale
=============================================================================
