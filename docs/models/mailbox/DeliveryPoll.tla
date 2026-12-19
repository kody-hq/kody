------------------------------ MODULE DeliveryPoll ------------------------------
(* createVerificationDeliveryPoll and PendingVerificationPage. A visible
   page retries a stalled read, or a navigation that rejects. Stop on a
   successful navigation or disposal. Delayed responses may still arrive. *)
CONSTANTS ReleaseWait, RetryNavigation, IgnoreStopped
VARIABLES phase, trial, old, stale
vars == <<phase,trial,old,stale>>
Init == /\ phase = "timer" /\ trial = "first" /\ old = FALSE /\ stale = FALSE
Tick == /\ phase = "timer" /\ phase' = "reading" /\ UNCHANGED <<trial,old,stale>>
Timeout == /\ phase = "reading" /\ trial = "first" /\ trial' = "retry"
           /\ old' = TRUE /\ phase' = IF ReleaseWait THEN "timer" ELSE "blocked"
           /\ UNCHANGED stale
Read == /\ phase = "reading" /\ phase' = "navigate" /\ UNCHANGED <<trial,old,stale>>
Reject == /\ phase = "navigate" /\ trial = "first" /\ trial' = "retry"
          /\ phase' = IF RetryNavigation THEN "timer" ELSE "blocked"
          /\ UNCHANGED <<old,stale>>
Leave == /\ phase = "reading" /\ phase' = "left" /\ old' = TRUE
         /\ UNCHANGED <<trial,stale>>
Navigate == /\ phase = "navigate" /\ phase' = "left" /\ UNCHANGED <<trial,old,stale>>
Late == /\ old /\ old' = FALSE /\ stale' = ~IgnoreStopped /\ UNCHANGED <<phase,trial>>
Next == Tick \/ Timeout \/ Read \/ Reject \/ Leave \/ Navigate \/ Late
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"timer","reading","navigate","blocked","left"}
          /\ trial \in {"first","retry"} /\ old \in BOOLEAN /\ stale \in BOOLEAN
CurrentOnly == ~stale
Progress == <>(phase = "left")
=============================================================================
