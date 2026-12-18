------------------------------ MODULE LeaveAndRejoin ------------------------------
(* Execution context detail. Opting out first has a local undo
   window. Another tab may opt back in after this tab sees confirmation. *)
CONSTANTS AcknowledgeLeave
VARIABLES stage, left, joined
vars == <<stage,left,joined>>
Init == /\ stage = "undo" /\ left = TRUE /\ joined = TRUE
Undo == /\ stage = "undo" /\ stage' = "undone" /\ left' = FALSE /\ UNCHANGED joined
Leave == /\ stage = "undo" /\ stage' = "sent" /\ UNCHANGED <<left,joined>>
Confirm == /\ stage = "sent" /\ stage' = "out"
           /\ joined' = FALSE /\ left' = ~AcknowledgeLeave
Rejoin == /\ stage = "out" /\ stage' = "in" /\ joined' = TRUE /\ UNCHANGED left
Next == Undo \/ Leave \/ Confirm \/ Rejoin
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"undo","undone","sent","out","in"}
          /\ left \in BOOLEAN /\ joined \in BOOLEAN
Visible == stage \in {"in","undone"} => (joined /\ ~left)
Settled == <>(stage \in {"in","undone"})
=============================================================================
