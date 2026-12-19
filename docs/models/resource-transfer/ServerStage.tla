------------------------------ MODULE ServerStage ------------------------------
(* runOrgResourceTransfer registers compensation before the hub import.
   One hub serializes two stageServerForTransfer operations for the same
   server. A loses its reply or finds B already staged. Its compensator
   can be delayed until B retries. Model eventual cleanup, not a process
   dying between RPCs. *)
CONSTANTS RegisterFirst, CheckStage, ReplaySame
VARIABLES a, b, owner, bad, refused
vars == <<a,b,owner,bad,refused>>
Init == /\ a = "new" /\ b = "new" /\ owner = "none"
        /\ bad = FALSE /\ refused = FALSE
ImportA == /\ a = "new" /\ owner' = IF owner = "none" THEN "a" ELSE owner
           /\ a' = IF RegisterFirst THEN "undo" ELSE "done"
           /\ UNCHANGED <<b,bad,refused>>
UndoA == /\ a = "undo" /\ a' = "done"
         /\ owner' = IF CheckStage /\ owner # "a" THEN owner ELSE "none"
         /\ bad' = (owner = "b" /\ ~CheckStage) /\ UNCHANGED <<b,refused>>
ImportB == /\ b = "new" /\ owner = "none" /\ owner' = "b"
           /\ b' = "retry" /\ UNCHANGED <<a,bad,refused>>
ReplayB == /\ b = "retry" /\ owner = "b" /\ b' = "done"
           /\ refused' = ~ReplaySame /\ UNCHANGED <<a,owner,bad>>
Next == ImportA \/ UndoA \/ ImportB \/ ReplayB
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ a \in {"new","undo","done"} /\ b \in {"new","retry","done"}
          /\ owner \in {"none","a","b"} /\ bad \in BOOLEAN /\ refused \in BOOLEAN
OwnUndo == ~bad
SameResult == ~refused
Usable == <>(owner = "b" /\ b = "done" /\ a = "done")
=============================================================================
