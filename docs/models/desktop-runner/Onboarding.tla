------------------------------ MODULE Onboarding ------------------------------
(* DesktopExecutionProvider and execution.cjs. A registration and its
   chain are already saved. The runner can stop while another operation
   loads the chain or before the desktop bridge records completion. *)
CONSTANTS SaveResume, CheckSetup, CheckBridge
VARIABLES seen, running, step, usedStale
vars == <<seen,running,step,usedStale>>
Init == /\ seen \in BOOLEAN /\ running = TRUE /\ step = "load" /\ usedStale = FALSE
Stop == /\ running /\ step \in {"load","resume"} /\ running' = FALSE
        /\ UNCHANGED <<seen,step,usedStale>>
Loaded == /\ step = "load"
          /\ step' = IF CheckSetup /\ ~running THEN "retry"
                     ELSE IF seen THEN "done" ELSE "resume"
          /\ usedStale' = (~running /\ ~CheckSetup)
          /\ UNCHANGED <<running,seen>>
Complete == /\ step = "resume"
            /\ step' = IF CheckBridge /\ ~running THEN "retry" ELSE "done"
            /\ seen' = (SaveResume /\ (running \/ ~CheckBridge))
            /\ UNCHANGED <<running,usedStale>>
Next == Stop \/ Loaded \/ Complete
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ seen \in BOOLEAN /\ running \in BOOLEAN /\ usedStale \in BOOLEAN
          /\ step \in {"load","resume","retry","done"}
SurviveReopen == step = "done" => seen
CurrentStep == ~usedStale
LiveAtSave == (step = "done" /\ ~usedStale) => running
Completes == <>(step \in {"done","retry"})
=============================================================================
