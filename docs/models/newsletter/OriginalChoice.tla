------------------------------ MODULE OriginalChoice ------------------------------
(* A public signup at time 1 yields a preference on an existing account.
   The signed account link can make an independent choice at time 2.
   A repeat on the original public identifier occurs at time 4. A delayed
   account opt-out at time 3 should beat the independent choice only.
   Use distinct instants, as the storage representation does not separate
   simultaneous choices with the same source. *)
EXTENDS Naturals
CONSTANTS CheckOrigin, CarryInherited
VARIABLES independent, cursor, preference, enabled
vars == <<independent,cursor,preference,enabled>>
Init == /\ independent \in BOOLEAN /\ cursor = "repeat"
        /\ preference = IF independent THEN 2 ELSE 1
        /\ enabled = TRUE
Repeat == /\ cursor = "repeat" /\ cursor' = "link"
          /\ preference' = IF CarryInherited /\ (~CheckOrigin \/ preference = 1)
                           THEN 4 ELSE preference
          /\ UNCHANGED <<independent,enabled>>
Link == /\ cursor = "link" /\ cursor' = "done"
        /\ enabled' = (preference > 3)
        /\ preference' = IF preference > 3 THEN preference ELSE 3
        /\ UNCHANGED independent
Next == Repeat \/ Link
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ independent \in BOOLEAN /\ cursor \in {"repeat","link","done"}
          /\ preference \in 1..4 /\ enabled \in BOOLEAN
AccountChoice == (cursor = "done" /\ independent) => ~enabled
SignupChoice == (cursor = "done" /\ ~independent) => enabled
Done == <>(cursor = "done")
=============================================================================
