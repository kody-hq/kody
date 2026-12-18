------------------------------ MODULE PanelCommand ------------------------------
(* DesktopMachinePanel.daemon and the native menu command effect. A
   pause request is in progress. Keep the pending resume command until
   it can own the slot. Bound the model to one outstanding menu event. *)
CONSTANTS Serialize, RetainCommand
VARIABLES first, second, paused, overlap
vars == <<first,second,paused,overlap>>
Init == /\ first = TRUE /\ second = "pending" /\ paused = FALSE /\ overlap = FALSE
FinishPause == /\ first /\ first' = FALSE /\ paused' = TRUE
               /\ UNCHANGED <<second,overlap>>
Consume == /\ second = "pending" /\ (~first \/ ~Serialize \/ ~RetainCommand)
           /\ second' = IF first /\ Serialize THEN "lost" ELSE "working"
           /\ overlap' = (first /\ ~Serialize)
           /\ UNCHANGED <<first,paused>>
FinishResume == /\ second = "working" /\ second' = "done" /\ paused' = FALSE
                /\ UNCHANGED <<first,overlap>>
Next == FinishPause \/ Consume \/ FinishResume
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ first \in BOOLEAN /\ paused \in BOOLEAN /\ overlap \in BOOLEAN
          /\ second \in {"pending","working","lost","done"}
NoOverlap == ~overlap
Retained == second # "lost"
Resumed == <>(~first /\ second = "done" /\ ~paused)
=============================================================================
