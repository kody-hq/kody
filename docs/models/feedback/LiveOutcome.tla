------------------------------ MODULE LiveOutcome ------------------------------
(* sendPlatformFeedbackOutcomeEmail has claimed a resolution and loaded
   the acknowledgement. A moderator can change the outcome in the meantime.
   The last D1 read is the boundary. Provider latency starts after it. *)
EXTENDS Naturals
CONSTANTS SameStatus, SameCycle, SameMessage, ReleaseOnFailure
VARIABLES state, cycle, message, phase, claim, sent
vars == <<state,cycle,message,phase,claim,sent>>
Init == /\ state = "resolved" /\ cycle = 0 /\ message = "original"
        /\ phase = "check" /\ claim = TRUE /\ sent = FALSE
Reopen == /\ phase = "check" /\ cycle = 0 /\ state = "resolved"
          /\ state' = "triaged" /\ cycle' = 1
          /\ UNCHANGED <<message,phase,claim,sent>>
Resolve == /\ phase = "check" /\ state = "triaged"
           /\ state' = "resolved" /\ UNCHANGED <<cycle,message,phase,claim,sent>>
Change == /\ phase = "check" /\ state = "resolved" /\ cycle = 0
          /\ \/ /\ state' = "removed" /\ UNCHANGED message
             \/ /\ message = "original" /\ message' = "edited" /\ UNCHANGED state
          /\ UNCHANGED <<cycle,phase,claim,sent>>
ReadFailure == /\ phase = "check" /\ phase' = "failed"
               /\ claim' = ~ReleaseOnFailure
               /\ UNCHANGED <<state,cycle,message,sent>>
Read == /\ phase = "check" /\ phase' = "done"
        /\ sent' = ((~SameStatus \/ state = "resolved") /\ (~SameCycle \/ cycle = 0)
                    /\ (~SameMessage \/ message = "original"))
        /\ claim' = sent'
        /\ UNCHANGED <<state,cycle,message>>
Next == Reopen \/ Resolve \/ Change \/ ReadFailure \/ Read
Spec == Init /\ [][Next]_vars
TypeOK == /\ state \in {"resolved","removed","triaged"} /\ cycle \in 0..1
          /\ message \in {"original","edited"} /\ phase \in {"check","done","failed"}
          /\ claim \in BOOLEAN /\ sent \in BOOLEAN
RightStatus == sent => state = "resolved"
RightCycle == sent => cycle = 0
RightText == sent => message = "original"
Retryable == phase = "failed" => ~claim
=============================================================================
