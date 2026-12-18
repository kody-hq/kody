------------------------------ MODULE LateFileWrite ------------------------------
(* FileStore.write timed out after starting an object PUT. remove and
   reserveCollaboration share a file ID. Account purge can finish removal
   too. The provider resolves the PUT before its settlement window ends. *)
CONSTANTS WaitForUpload, PurgeWait, RespectTombstone
VARIABLES live, reserved, late, due, work, blob, retried
vars == <<live,reserved,late,due,work,blob,retried>>
Init == /\ live = TRUE /\ reserved = TRUE /\ late = TRUE
        /\ due = FALSE /\ work = FALSE /\ blob = FALSE /\ retried = FALSE
Remove == /\ live /\ live' = FALSE /\ reserved' = FALSE /\ work' = TRUE
          /\ UNCHANGED <<late,due,blob,retried>>
Reserve == /\ ~retried /\ retried' = TRUE
           /\ reserved' = (live \/ ~RespectTombstone)
           /\ UNCHANGED <<live,late,due,work,blob>>
Upload == /\ late /\ late' = FALSE /\ blob' \in BOOLEAN
          /\ UNCHANGED <<live,reserved,due,work,retried>>
Grace == /\ ~late /\ ~due /\ due' = TRUE
         /\ UNCHANGED <<live,reserved,late,work,blob,retried>>
Delete(wait) == /\ work /\ (due \/ ~wait)
                /\ blob' = FALSE /\ work' = FALSE
                /\ UNCHANGED <<live,reserved,late,due,retried>>
Next == Remove \/ Reserve \/ Upload \/ Grace \/ Delete(WaitForUpload) \/ Delete(PurgeWait)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ live \in BOOLEAN /\ reserved \in BOOLEAN /\ late \in BOOLEAN
          /\ due \in BOOLEAN /\ work \in BOOLEAN /\ blob \in BOOLEAN /\ retried \in BOOLEAN
QuotaReleased == ~live => ~reserved
CanClean == (~live /\ blob) => work
Gone == <>(~live /\ ~late /\ ~work /\ ~blob)
=============================================================================
