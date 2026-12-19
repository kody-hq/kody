------------------------------ MODULE Dispatch ------------------------------
(* ExecutionContextSessionV1Base in execution-contexts/session-do.ts.
   Start after #dispatchQueued has sent a request. The alarm (#expireQueued)
   can run before acceptance or after a commit while dispatch awaits
   the alarm setup or run.commit send. Time only advances across turns. *)
CONSTANTS CheckQueue, AtomicHandoff
VARIABLES queue, run, overdue
vars == <<queue, run, overdue>>
Init == /\ queue = "queued" /\ run = "offered" /\ overdue = FALSE
Tick == /\ ~overdue /\ overdue' = TRUE /\ UNCHANGED <<queue, run>>
Expire == /\ overdue /\ queue = "queued"
          /\ queue' = "expired" /\ UNCHANGED <<run, overdue>>
Accept == /\ run = "offered"
          /\ IF CheckQueue /\ (overdue \/ queue # "queued")
             THEN /\ run' = "aborted" /\ UNCHANGED queue
             ELSE /\ run' = "committed"
                  /\ queue' = IF AtomicHandoff /\ queue = "queued"
                              THEN "removed" ELSE queue
          /\ UNCHANGED overdue
Drain == /\ run = "committed" /\ queue = "queued"
         /\ queue' = "removed" /\ UNCHANGED <<run, overdue>>
Next == Tick \/ Expire \/ Accept \/ Drain
Spec == Init /\ [][Next]_vars
TypeOK == /\ queue \in {"queued","removed","expired"}
          /\ run \in {"offered","committed","aborted"} /\ overdue \in BOOLEAN
NoExpiredCommit == ~(queue = "expired" /\ run = "committed")
=============================================================================
