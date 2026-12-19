------------------------------ MODULE StorageCutover ------------------------------
(* Guest claim -> runOrgResourceTransfer. Counts do not detect a
   replacement in place. A live hold must cover the copy and cutover,
   and an abort can clean only its own target. A lost batch reply can
   happen after ownership moved. *)
CONSTANTS FreezeSource, CheckHold, ScopeCleanup, ReadDecision
VARIABLES pc, hold, source, target, owner, edit, second
vars == <<pc,hold,source,target,owner,edit,second>>
Data == {"old","new"}
Init == /\ pc = "start" /\ source = "old" /\ target = "empty"
        /\ hold = FALSE /\ owner = "src" /\ edit = FALSE /\ second = "start"
Copy == /\ pc = "start" /\ pc' = "copied" /\ target' = source /\ hold' = TRUE
        /\ UNCHANGED <<source,owner,edit,second>>
Compete == /\ pc = "copied" /\ second = "start" /\ second' = "abort"
           /\ UNCHANGED <<pc,hold,source,target,owner,edit>>
AbortSecond == /\ second = "abort" /\ second' = "done"
               /\ target' = IF ScopeCleanup THEN target ELSE "empty"
               /\ UNCHANGED <<pc,hold,source,owner,edit>>
Expire == /\ pc = "copied" /\ hold /\ hold' = FALSE
          /\ UNCHANGED <<pc,source,target,owner,edit,second>>
Write == /\ owner = "src" /\ ~edit /\ (~FreezeSource \/ ~hold)
         /\ source' = "new" /\ edit' = TRUE
         /\ UNCHANGED <<pc,hold,target,owner,second>>
Commit == /\ pc = "copied" /\ (~CheckHold \/ hold)
          /\ owner' = "dst" /\ pc' \in {"missing","applied"}
          /\ UNCHANGED <<hold,source,target,edit,second>>
Cancel == /\ pc = "copied" /\ ~hold /\ pc' = "aborted" /\ target' = "empty"
          /\ UNCHANGED <<hold,source,owner,edit,second>>
Recover == /\ pc = "missing" /\ pc' = "applied"
           /\ target' = IF ReadDecision THEN target ELSE "empty"
           /\ UNCHANGED <<hold,source,owner,edit,second>>
Next == Copy \/ Compete \/ AbortSecond \/ Expire \/ Write \/ Commit \/ Cancel \/ Recover
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ pc \in {"start","copied","missing","applied","aborted"}
          /\ hold \in BOOLEAN /\ source \in Data /\ target \in (Data \cup {"empty"})
          /\ owner \in {"src","dst"} /\ edit \in BOOLEAN /\ second \in {"start","abort","done"}
AllWrites == owner = "dst" => target = source
Settled == <>(pc \in {"applied","aborted"} /\ second # "abort")
=============================================================================
