------------------------------ MODULE PointerCharge ------------------------------
(* systemInboundDedupeTombstoneStatements and chargeSystemInboundDeliveryOnce.
   The 48-hour window can end between two reads of the same fingerprint.
   A retry holding the first window must not charge its deleted message
   after a new delivery reuses the pending pointer. *)
CONSTANTS CheckOwner, AtWrite, ScopeDelete
VARIABLES pointer, stored, deletion, retry, observed, staleCharge
vars == <<pointer,stored,deletion,retry,observed,staleCharge>>
Pointers == {"first","deleted","second"}
Init == /\ pointer = "first" /\ stored \in BOOLEAN /\ deletion = "ready"
        /\ retry = "read" /\ observed = "first" /\ staleCharge = FALSE
List == /\ deletion = "ready" /\ stored /\ pointer = "first"
        /\ deletion' = "listed" /\ UNCHANGED <<pointer,stored,retry,observed,staleCharge>>
Delete == /\ deletion = "listed" /\ stored' = FALSE
          /\ deletion' = IF pointer = "second" /\ ~ScopeDelete THEN "wrong" ELSE "done"
          /\ pointer' = IF ScopeDelete /\ pointer = "second" THEN pointer ELSE "deleted"
          /\ UNCHANGED <<retry,observed,staleCharge>>
Rollover == /\ pointer # "second" /\ pointer' = "second"
            /\ UNCHANGED <<stored,deletion,retry,observed,staleCharge>>
Prepare == /\ retry = "read" /\ observed' = pointer
           /\ retry' = IF stored \/ pointer = "deleted" THEN "done" ELSE "write"
           /\ UNCHANGED <<pointer,stored,deletion,staleCharge>>
Charge == LET view == IF AtWrite THEN pointer ELSE observed
              accept == view # "deleted" /\ (~CheckOwner \/ view = "first")
          IN /\ retry = "write" /\ retry' = "done" /\ staleCharge' = (accept /\ pointer # "first")
             /\ stored' = (stored \/ accept) /\ UNCHANGED <<pointer,deletion,observed>>
Next == List \/ Delete \/ Rollover \/ Prepare \/ Charge
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ pointer \in Pointers /\ observed \in Pointers /\ stored \in BOOLEAN
          /\ deletion \in {"ready","listed","done","wrong"} /\ retry \in {"read","write","done"}
          /\ staleCharge \in BOOLEAN
NoResurrection == ~staleCharge /\ (deletion = "done" => ~stored)
KeepWindow == deletion # "wrong"
Settled == <>(retry = "done" /\ pointer = "second")
=============================================================================
