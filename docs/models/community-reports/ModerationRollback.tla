------------------------------ MODULE ModerationRollback ------------------------------
(* A new package tries to claim a URL held by an active listing whose
   source was removed. The publish fails. The listing can be delisted by
   report review at any point, including between release and rollback. *)
CONSTANTS CheckRelease, CheckPending, CheckResolved
VARIABLES status, report, owner, stale, revived
vars == <<status,report,owner,stale,revived>>
Init == /\ status = "active" /\ report = "open" /\ owner = "release"
        /\ stale = FALSE /\ revived = FALSE
Release == /\ owner = "release"
           /\ owner' = IF CheckRelease /\ status # "active" THEN "done" ELSE "restore"
           /\ stale' = (status # "active" /\ owner' = "restore")
           /\ status' = "delisted" /\ UNCHANGED <<report,revived>>
Reserve == /\ report = "open" /\ report' = "pending"
           /\ UNCHANGED <<status,owner,stale,revived>>
Delist == /\ report = "pending" /\ report' = "applied" /\ status' = "delisted"
          /\ UNCHANGED <<owner,stale,revived>>
Resolve == /\ report = "applied" /\ report' = "resolved"
           /\ UNCHANGED <<owner,status,stale,revived>>
Blocked == (CheckPending /\ report \in {"pending","applied"})
           \/ (CheckResolved /\ report = "resolved")
Restore == /\ owner = "restore" /\ owner' = "done"
           /\ status' = IF Blocked THEN status ELSE "active"
           /\ revived' = (~Blocked /\ report # "open")
           /\ UNCHANGED <<report,stale>>
Next == Release \/ Reserve \/ Delist \/ Resolve \/ Restore
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ status \in {"active","delisted"}
          /\ report \in {"open","pending","applied","resolved"}
          /\ owner \in {"release","restore","done"}
          /\ stale \in BOOLEAN /\ revived \in BOOLEAN
OwnedRelease == ~stale
KeepDecision == ~revived
RestoreIfFree == (owner = "done" /\ report = "open") => status = "active"
Finished == <>(owner = "done" /\ report = "resolved")
=============================================================================
