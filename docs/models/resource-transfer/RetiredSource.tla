------------------------------ MODULE RetiredSource ------------------------------
(* StorageRunner.finishOrgTransferHold follows one committed transfer.
   A package that resolved storage before the move can write after cleanup.
   Give old requests one full write fence from cleanup. Include eviction
   and one later transfer into this bucket, with commit or abort. *)
CONSTANTS Retain, Persist, Restore, Release, FullInterval, Expire
VARIABLES phase, frozen, previous, evicted, attempted, orphaned
vars == <<phase,frozen,previous,evicted,attempted,orphaned>>
Init == /\ phase = "moving" /\ frozen = TRUE /\ previous = FALSE
        /\ evicted = FALSE /\ attempted = FALSE /\ orphaned = FALSE
Clear == /\ phase = "moving" /\ phase' = "away" /\ frozen' \in {Retain, Retain /\ FullInterval}
         /\ UNCHANGED <<previous,evicted,attempted,orphaned>>
Evict == /\ phase \in {"away","aborted"} /\ ~evicted /\ evicted' = TRUE
         /\ frozen' = (Persist /\ frozen)
         /\ UNCHANGED <<phase,previous,attempted,orphaned>>
StaleWrite == /\ phase \in {"away","back","aborted"} /\ ~attempted
              /\ attempted' = TRUE /\ orphaned' = ~frozen
              /\ UNCHANGED <<phase,frozen,previous,evicted>>
Acquire == /\ phase = "away" /\ phase' = "back"
           /\ previous' = frozen /\ frozen' = TRUE
           /\ UNCHANGED <<evicted,attempted,orphaned>>
Abort == /\ phase = "back" /\ phase' = "aborted"
         /\ frozen' = (Restore /\ previous)
         /\ UNCHANGED <<previous,evicted,attempted,orphaned>>
Commit == /\ phase = "back" /\ phase' = "here" /\ frozen' = ~Release
          /\ UNCHANGED <<previous,evicted,attempted,orphaned>>
ExpireFence == /\ phase \in {"away","aborted"} /\ phase' = "expired"
               /\ frozen' = (frozen /\ ~Expire)
               /\ UNCHANGED <<previous,evicted,attempted,orphaned>>
Next == Clear \/ Evict \/ StaleWrite \/ Acquire \/ Abort \/ Commit \/ ExpireFence
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"moving","away","back","aborted","here","expired"}
          /\ frozen \in BOOLEAN /\ previous \in BOOLEAN /\ evicted \in BOOLEAN
          /\ attempted \in BOOLEAN /\ orphaned \in BOOLEAN
NoStrayWrite == ~orphaned
Available == phase \in {"here","expired"} => ~frozen
Decided == <>(phase \in {"expired","here"})
=============================================================================
