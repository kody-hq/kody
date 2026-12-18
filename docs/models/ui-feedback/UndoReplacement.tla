------------------------------ MODULE UndoReplacement ------------------------------
(* createUndoableActionController. Starting B can encounter A's
   pending timeout, or join an existing settlement during teardown.
   A's callback rejects. B is still owed a commit or an undo. *)
EXTENDS Naturals
CONSTANTS ReleaseOnFailure, ObserveFailure, DrainOnDispose
VARIABLES active, next, closed, reports
vars == <<active,next,closed,reports>>
Init == /\ active \in {"waiting","committing"} /\ next = "queued"
        /\ closed = FALSE /\ reports = 0
Begin == /\ active = "waiting" /\ active' = "committing"
         /\ UNCHANGED <<next,closed,reports>>
Dispose == /\ ~closed /\ closed' = TRUE
           /\ next' = IF next = "waiting" THEN "committed" ELSE next
           /\ UNCHANGED <<active,reports>>
Reject == /\ active = "committing" /\ active' = "idle"
          /\ reports' = IF ObserveFailure THEN 1 ELSE 0
          /\ next' = IF ReleaseOnFailure THEN "admitted" ELSE "lost"
          /\ UNCHANGED closed
Schedule == /\ next = "admitted"
            /\ next' = IF closed /\ DrainOnDispose THEN "committed" ELSE "waiting"
            /\ UNCHANGED <<active,closed,reports>>
Finish == /\ next = "waiting" /\ ~closed
          /\ next' \in {"committed","undone"}
          /\ UNCHANGED <<active,closed,reports>>
Next == Begin \/ Dispose \/ Reject \/ Schedule \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ active \in {"waiting","committing","idle"} /\ reports \in 0..1
          /\ next \in {"queued","admitted","waiting","undone","committed","lost"}
          /\ closed \in BOOLEAN
Retained == next # "lost"
Reported == active = "idle" => reports = 1
Drain == closed => next # "waiting"
Settled == <>(next \in {"committed","undone"})
=============================================================================
