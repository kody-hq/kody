------------------------------ MODULE StopAttempts ------------------------------
(* cancelWorkflowRunForUser. The engine has stopped. A second caller or list
   refresh can publish its observations before or after the final reread.
   A completed task has its own settlement path. A terminated instance has
   none, even if the local cancelled status loses the conditional write. *)
CONSTANTS ReconcileRead, ReconcileWrite, OnlyStopped
VARIABLES projection, cancel, closed
vars == <<projection,cancel,closed>>
Init == /\ projection = "running" /\ cancel = "read" /\ closed = FALSE
Observe == /\ projection = "running"
           /\ projection' \in {"terminated","completed"}
           /\ UNCHANGED <<cancel,closed>>
Read == /\ cancel = "read"
        /\ cancel' = IF projection = "running" THEN "write" ELSE "done"
        /\ closed' = (ReconcileRead /\ projection # "running"
                      /\ (projection = "terminated" \/ ~OnlyStopped))
        /\ UNCHANGED projection
Write == /\ cancel = "write" /\ cancel' = "done"
         /\ projection' = IF projection = "running" THEN "cancelled" ELSE projection
         /\ closed' = (projection' = "cancelled" \/
                       (ReconcileWrite /\ (projection' = "terminated" \/ ~OnlyStopped)))
Next == Observe \/ Read \/ Write
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ projection \in {"running","terminated","completed","cancelled"}
          /\ cancel \in {"read","write","done"} /\ closed \in BOOLEAN
NoStrandedStep == (cancel = "done" /\ projection \in {"terminated","cancelled"}) => closed
KeepCompletion == (projection = "completed") => ~closed
Done == <>(cancel = "done")
=============================================================================
