------------------------------ MODULE DetachedBlobs ------------------------------
(* FileStore.remove commits a tombstone and external/R2 work together.
   Each external delete may fail or be interrupted before acknowledgement.
   An account purge must not clear the work while a claimant can write. *)
CONSTANTS PersistRefs, WaitForDeletes, DrainDetached
Keys == {"bucket","provider"}
VARIABLES catalog, queued, blobs, inFlight, purged
vars == <<catalog, queued, blobs, inFlight, purged>>
Init == /\ catalog = TRUE /\ queued = {} /\ blobs = Keys /\ inFlight = {}
        /\ purged = FALSE
Remove == /\ catalog /\ catalog' = FALSE
          /\ queued' = IF PersistRefs THEN Keys ELSE {}
          /\ UNCHANGED <<blobs,inFlight,purged>>
Begin(k) == /\ k \in queued \ inFlight /\ inFlight' = inFlight \cup {k}
            /\ UNCHANGED <<catalog,queued,blobs,purged>>
Delete(k) == /\ k \in inFlight /\ blobs' = blobs \ {k}
             /\ UNCHANGED <<catalog,queued,inFlight,purged>>
Ack(k) == /\ k \in inFlight /\ k \notin blobs
          /\ queued' = queued \ {k} /\ inFlight' = inFlight \ {k}
          /\ UNCHANGED <<catalog,blobs,purged>>
Reset == /\ inFlight # {} /\ inFlight' = {}
         /\ UNCHANGED <<catalog,queued,blobs,purged>>
Purge == /\ ~catalog /\ ~purged /\ (~WaitForDeletes \/ inFlight = {})
         /\ purged' = TRUE /\ queued' = {}
         /\ blobs' = IF DrainDetached THEN {} ELSE blobs
         /\ UNCHANGED <<catalog,inFlight>>
Next == Remove \/ Purge \/ Reset \/ \E k \in Keys : Begin(k) \/ Delete(k) \/ Ack(k)
Spec == Init /\ [][Next]_vars
TypeOK == /\ catalog \in BOOLEAN /\ purged \in BOOLEAN
          /\ queued \subseteq Keys /\ blobs \subseteq Keys /\ inFlight \subseteq Keys
RecoverableBlobs == ~catalog /\ ~purged => blobs \subseteq queued
PurgeQuiet == purged => inFlight = {}
NoDetachedLeaks == purged => blobs = {}
=============================================================================
