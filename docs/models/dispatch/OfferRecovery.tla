------------------------------ MODULE OfferRecovery ------------------------------
(* session-do.ts: accept, setPaused, #stageQueuedFailure and alarm.
   One live socket, one run. The last request may be either run.commit or
   run.start. A reset discards volatile bookkeeping but survives in SQL.
   Once the daemon has received an abort it has no slot to release. *)
CONSTANTS FencePause, WaitForDecision, DurableFailure
VARIABLES state, paused, fenced, held, delivered, record
vars == <<state, paused, fenced, held, delivered, record>>
Init == /\ state = "offered" /\ paused = FALSE /\ fenced = FALSE
        /\ held = TRUE /\ delivered = FALSE
        /\ record = "open"
Pause == /\ ~paused /\ state = "offered"
         /\ paused' = TRUE /\ fenced' = TRUE
         /\ state' = IF FencePause THEN "aborted" ELSE state
         /\ record' = IF DurableFailure THEN "pending" ELSE "volatile"
         /\ UNCHANGED <<held, delivered>>
Resume == /\ paused /\ paused' = FALSE
          /\ UNCHANGED <<state, fenced, held, delivered, record>>
Commit == /\ state = "offered" /\ ~paused /\ state' = "committed"
          /\ UNCHANGED <<paused, fenced, held, delivered, record>>
Timeout == /\ ~WaitForDecision /\ held /\ ~delivered
           /\ held' = FALSE
           /\ UNCHANGED <<state, paused, fenced, delivered, record>>
Deliver == /\ state # "offered" /\ ~delivered /\ delivered' = TRUE
           /\ held' = (state = "committed" /\ held)
           /\ UNCHANGED <<state, paused, fenced, record>>
Reset == /\ record = "volatile" /\ record' = "lost"
         /\ UNCHANGED <<state, paused, fenced, held, delivered>>
Settle == /\ record \in {"volatile", "pending"} /\ record' = "finished"
          /\ UNCHANGED <<state, paused, fenced, held, delivered>>
Next == Pause \/ Resume \/ Commit \/ Timeout \/ Deliver \/ Reset \/ Settle
Spec == Init /\ [][Next]_vars
TypeOK == /\ state \in {"offered","aborted","committed"}
          /\ record \in {"open","volatile","pending","lost","finished"}
          /\ paused \in BOOLEAN /\ fenced \in BOOLEAN
          /\ held \in BOOLEAN /\ delivered \in BOOLEAN
PauseIsFinal == ~(fenced /\ state = "committed")
CommitDelivered == (delivered /\ state = "committed") => held
Recoverable == record # "lost"
=============================================================================
