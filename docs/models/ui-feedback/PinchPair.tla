------------------------------ MODULE PinchPair ------------------------------
(* avatarCropPointerDelta. Two contacts form the active pair, and
   a third can move before taking over. Different pairs have different
   starting distances. Compare the active pair on both sides of a move. *)
CONSTANTS SamePair
VARIABLES third, pair, baseline, measured
vars == <<third,pair,baseline,measured>>
Init == /\ third = "up" /\ pair = "ab" /\ baseline = "ab" /\ measured = FALSE
Down == /\ third = "up" /\ third' = "down"
        /\ UNCHANGED <<pair,baseline,measured>>
Lift == /\ third = "down" /\ third' = "active" /\ pair' \in {"ac","bc"}
        /\ measured' = FALSE /\ UNCHANGED baseline
Move == /\ ~measured /\ measured' = TRUE
        /\ baseline' = IF SamePair THEN pair ELSE baseline
        /\ UNCHANGED <<third,pair>>
Next == Down \/ Lift \/ Move
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ third \in {"up","down","active"} /\ pair \in {"ab","ac","bc"}
          /\ baseline \in {"ab","ac","bc"} /\ measured \in BOOLEAN
NoJump == measured => pair = baseline
Pinched == <>(third = "active" /\ measured)
=============================================================================
