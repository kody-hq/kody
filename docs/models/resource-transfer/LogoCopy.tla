------------------------------ MODULE LogoCopy ------------------------------
(* runOrgResourceTransfer copies a logo before building its D1 batch.
   Two attempts passed planning. Only one can commit. The other deletes
   its own copy as compensation, even if the PUT response was lost. *)
CONSTANTS OwnCopy, CheckCommit, PrepareUndo
VARIABLES a, b, objects, live
vars == <<a,b,objects,live>>
KeyB == IF OwnCopy THEN "b" ELSE "a"
Init == /\ a = "copy" /\ b = "copy" /\ objects = {} /\ live = "source"
CopyA == /\ a = "copy" /\ a' = "batch" /\ objects' = objects \cup {"a"}
         /\ UNCHANGED <<b,live>>
CopyB == /\ b = "copy" /\ b' \in {"batch", IF PrepareUndo THEN "undo" ELSE "done"}
         /\ objects' = objects \cup {KeyB}
         /\ UNCHANGED <<a,live>>
CommitA == /\ a = "batch" /\ live = "source" /\ live' = "a"
           /\ a' \in {"done","missing"} /\ UNCHANGED <<b,objects>>
RecoverA == /\ a = "missing" /\ a' = "done"
            /\ objects' = IF CheckCommit THEN objects ELSE objects \ {"a"}
            /\ UNCHANGED <<b,live>>
ConflictB == /\ b = "batch" /\ live = "a" /\ b' = "undo"
             /\ UNCHANGED <<a,objects,live>>
UndoB == /\ b = "undo" /\ b' = "done" /\ objects' = objects \ {KeyB}
         /\ UNCHANGED <<a,live>>
Next == CopyA \/ CopyB \/ CommitA \/ RecoverA \/ ConflictB \/ UndoB
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ a \in {"copy","batch","done","missing"} /\ b \in {"copy","batch","undo","done"}
          /\ objects \subseteq {"a","b"} /\ live \in {"source","a"}
NoOrphan == (b = "done" /\ OwnCopy) => KeyB \notin objects
LogoExists == live = "a" => live \in objects
Done == <>(a = "done" /\ b = "done")
=============================================================================
