------------------------------ MODULE ColdRead ------------------------------
(* execution.cjs. Two overlapping desktop polls, both started before
   either returns. A cold reader may display the newest finished status
   without starting a runner from an obsolete probe. One registration. *)
CONSTANTS RenderFirst, KeepNewer, FenceAction
VARIABLES early, late, shown, changed
vars == <<early,late,shown,changed>>
Init == /\ early = FALSE /\ late = FALSE /\ shown = "none" /\ changed = FALSE
First == /\ ~early /\ early' = TRUE
         /\ shown' = IF late THEN IF KeepNewer THEN shown ELSE "first"
                     ELSE IF RenderFirst THEN "first" ELSE shown
         /\ changed' = ~FenceAction /\ UNCHANGED late
Second == /\ ~late /\ late' = TRUE /\ shown' = "second"
          /\ UNCHANGED <<early,changed>>
Next == First \/ Second
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ early \in BOOLEAN /\ late \in BOOLEAN /\ changed \in BOOLEAN
          /\ shown \in {"none","first","second"}
ColdResult == (early /\ ~late) => shown = "first"
NewerWins == late => shown = "second"
OnlyCurrentPoll == ~changed
Settled == <>(early /\ late)
=============================================================================
