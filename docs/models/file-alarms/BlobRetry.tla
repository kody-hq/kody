------------------------------ MODULE BlobRetry ------------------------------
(* FileStore.claimDeletedBlobs and cleanDeletedBlobs. A full page
   fails at the provider. There might be a ninth key or a shared alarm
   from a different task. Both can wake cleanup before the retry window. *)
CONSTANTS LookAhead, RememberFailure, MinDeadline
VARIABLES more, other, wake, phase, delayed, repeated
vars == <<more,other,wake,phase,delayed,repeated>>
Init == /\ more \in BOOLEAN /\ other \in BOOLEAN /\ phase = "read"
        /\ wake = "none" /\ delayed = FALSE /\ repeated = FALSE
Claim == /\ phase = "read" /\ phase' = "delete"
         /\ wake' = IF more \/ ~LookAhead THEN "soon"
                    ELSE IF other /\ MinDeadline THEN "other" ELSE "later"
         /\ UNCHANGED <<more,other,delayed,repeated>>
Fail == /\ phase = "delete" /\ phase' = "failed"
        /\ delayed' = RememberFailure /\ UNCHANGED <<more,other,wake,repeated>>
(* A fast unrelated wake can encounter this page again after wrap. *)
Alarm == /\ phase = "failed" /\ phase' = "done"
         /\ repeated' = (wake # "later" /\ ~delayed)
         /\ UNCHANGED <<more,other,wake,delayed>>
Next == Claim \/ Fail \/ Alarm
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ more \in BOOLEAN /\ other \in BOOLEAN /\ delayed \in BOOLEAN
          /\ repeated \in BOOLEAN /\ wake \in {"none","soon","other","later"}
          /\ phase \in {"read","delete","failed","done"}
FullTail == (phase # "read" /\ ~more /\ ~other) => wake = "later"
KeepEarlier == (phase # "read" /\ other) => wake # "later"
KeepPaging == (phase # "read" /\ more) => wake = "soon"
NoImmediateRetry == ~repeated
Settled == <>(phase = "done")
=============================================================================
