------------------------------ MODULE DeferredPause ------------------------------
(* A routed execution or an older serialized request reports a
   pause after the trigger has changed. Revision zero denotes the
   migrated row. A mapping mutation, or pausing and turning a trigger
   back on, can leave the same enabled state and wall-clock time. *)
EXTENDS Naturals
CONSTANTS AdvancePick, CarryRevision, BoundLegacy
VARIABLES route, initial, rev, phase, edited, paused
vars == <<route,initial,rev,phase,edited,paused>>
Init == /\ route \in {"old","lease"} /\ phase = "sent"
        /\ initial = IF route = "old" THEN 0 ELSE 1
        /\ rev = initial /\ edited = FALSE /\ paused = FALSE
Change == /\ phase = "sent" /\ ~edited /\ edited' = TRUE
          /\ rev' \in {rev + 1, IF AdvancePick THEN rev + 1 ELSE rev}
          /\ UNCHANGED <<route,initial,phase,paused>>
Callback == LET expected == IF route = "old"
                            THEN (IF BoundLegacy THEN 0 ELSE rev)
                            ELSE (IF CarryRevision THEN initial ELSE 0)
            IN /\ phase = "sent" /\ phase' = "done"
               /\ paused' = (expected = rev)
               /\ UNCHANGED <<route,initial,rev,edited>>
Next == Change \/ Callback
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ route \in {"old","lease"} /\ initial \in 0..1 /\ rev \in 0..2
          /\ phase \in {"sent","done"} /\ edited \in BOOLEAN /\ paused \in BOOLEAN
FreshPause == paused => ~edited
KeepCurrent == (phase = "done" /\ ~edited) => paused
Done == <>(phase = "done")
=============================================================================
