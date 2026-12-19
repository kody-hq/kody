------------------------------ MODULE ConcurrentResume ------------------------------
(* planEnablementRuns races another resume of the same pause. Preserve
   both distinct events if the same trigger wins and the recheck succeeds.
   A new trigger, another off/on cycle or an ineligible winner cannot
   inherit the prior event. Dispatch checks once more after planning. *)
CONSTANTS Adopt, CompareTrigger, CompareRevision, CheckAgain
VARIABLES phase, winner, ready, offered
vars == <<phase,winner,ready,offered>>
Cases == {"same","replacement","newActivation"}
Init == /\ phase = "checking" /\ winner \in Cases
        /\ ready \in BOOLEAN /\ offered = FALSE
Compete == /\ phase = "checking" /\ phase' = "lost"
           /\ UNCHANGED <<winner,ready,offered>>
Read == /\ phase = "lost" /\ phase' = "done"
        /\ offered' = (Adopt /\ (~CompareTrigger \/ winner # "replacement")
                        /\ (~CompareRevision \/ winner # "newActivation")
                        /\ (~CheckAgain \/ ready))
        /\ UNCHANGED <<winner,ready>>
Next == Compete \/ Read
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"checking","lost","done"} /\ winner \in Cases
          /\ ready \in BOOLEAN /\ offered \in BOOLEAN
BothEvents == (phase = "done" /\ winner = "same" /\ ready) => offered
Valid == offered => (winner = "same" /\ ready)
Done == <>(phase = "done")
=============================================================================
