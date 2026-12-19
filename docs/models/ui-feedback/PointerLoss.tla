------------------------------ MODULE PointerLoss ------------------------------
(* landing-testimonials-carousel. The first pointer never sends a
   terminal event to this window. Another press can arrive after focus
   returns. A move may have crossed the drag threshold before blur. *)
CONSTANTS CancelBlur, CancelHide
VARIABLES state, event, active
vars == <<state,event,active>>
Init == /\ state = "first" /\ event = "none" /\ active = "press"
Drag == /\ state = "first" /\ active = "press" /\ active' = "drag"
        /\ UNCHANGED <<event,state>>
Lose == /\ state = "first" /\ state' = "away"
        /\ event' \in {"blur","hide"}
        /\ active' = IF (event' = "blur" /\ CancelBlur) \/ (event' = "hide" /\ CancelHide)
                     THEN "idle" ELSE active
Return == /\ state = "away" /\ state' = "second"
          /\ active' = IF active = "idle" THEN "new" ELSE active
          /\ UNCHANGED event
Next == Drag \/ Lose \/ Return
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ state \in {"first","away","second"}
          /\ event \in {"none","blur","hide"} /\ active \in {"idle","press","drag","new"}
AcceptNext == state = "second" => active = "new"
Returns == <>(state = "second")
=============================================================================
