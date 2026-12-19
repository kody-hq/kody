------------------------------ MODULE ConfirmBatch ------------------------------
(* confirmNewsletterChoice. Two callbacks already looked up the same token.
   The first write can fail at either INSERT. A queue error occurs after
   the batch and preserves the new event for subsequent delivery. *)
EXTENDS Naturals
CONSTANTS RollBack, GateOutbox, GatePreference, KeepOnError
VARIABLES token, events, mirrors, attempts, queue, consumed
vars == <<token,events,mirrors,attempts,queue,consumed>>
Init == /\ token = TRUE /\ events = 0 /\ mirrors = 0 /\ attempts = 0
        /\ queue = "idle" /\ consumed = FALSE
Commit ==
    /\ attempts < 2 /\ attempts' = attempts + 1
    /\ token' = FALSE /\ consumed' = TRUE
    /\ events' = IF token \/ ~GateOutbox THEN events + 1 ELSE events
    /\ mirrors' = IF token \/ ~GatePreference THEN mirrors + 1 ELSE mirrors
    /\ queue' = IF token THEN "ready" ELSE queue
InsertError ==
    /\ token /\ attempts = 0 /\ attempts' = 1
    /\ token' = RollBack /\ consumed' = ~RollBack
    /\ UNCHANGED <<events,mirrors,queue>>
Enqueue ==
    /\ queue = "ready" /\ queue' \in {"error","queued"}
    /\ events' = IF queue' = "error" /\ ~KeepOnError THEN 0 ELSE events
    /\ UNCHANGED <<token,mirrors,attempts,consumed>>
Next == Commit \/ InsertError \/ Enqueue
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ attempts \in 0..2 /\ events \in 0..2 /\ mirrors \in 0..2
          /\ token \in BOOLEAN /\ consumed \in BOOLEAN
          /\ queue \in {"idle","ready","error","queued"}
AllOrNothing == /\ token = ~consumed /\ (consumed => mirrors > 0)
SingleEvent == events <= 1
SingleMirror == mirrors <= 1
RetainEvent == queue = "error" => events = 1
Recorded == <>(~token /\ events = 1 /\ mirrors = 1)
=============================================================================
