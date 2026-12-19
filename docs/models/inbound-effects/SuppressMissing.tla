------------------------------ MODULE SuppressMissing ------------------------------
(* processInboundDeliveryEffects reads a missing message then claims the
   subscription effect. A reset or lease expiry lets a successor reclaim it
   before the original completion. The result must describe the actual write. *)
CONSTANTS CheckLease, UseReply
VARIABLES lease, state, reply, result
vars == <<lease,state,reply,result>>
Init == /\ lease = "first" /\ state = "claimed"
        /\ reply = "none" /\ result = "pending"
Replace == /\ lease = "first" /\ state = "claimed"
           /\ lease' = "next" /\ UNCHANGED <<state,reply,result>>
Suppress == /\ reply = "none"
            /\ reply' = IF ~CheckLease \/ lease = "first" THEN "ok" ELSE "lost"
            /\ state' = IF reply' = "ok" THEN "suppressed" ELSE state
            /\ UNCHANGED <<lease,result>>
Return == /\ result = "pending" /\ reply # "none"
          /\ result' = IF UseReply /\ reply = "lost" THEN "stale" ELSE "missing"
          /\ UNCHANGED <<state,lease,reply>>
Next == Replace \/ Suppress \/ Return
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ lease \in {"first","next"} /\ state \in {"claimed","suppressed"}
          /\ reply \in {"none","ok","lost"}
          /\ result \in {"pending","stale","missing"}
OwnerOnly == lease = "next" => state = "claimed"
ReportedWrite == result = "missing" => state = "suppressed"
Responded == <>(result # "pending")
=============================================================================
