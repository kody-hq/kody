------------------------------ MODULE EnablementGate ------------------------------
(* planEnablementRuns loads one row before waiting on a dependency.
   A user can turn it off or a different event can pause it again even
   at the same millisecond. Treat the final pre-dispatch read as the
   scheduling decision. Calls already started are outside this model. *)
CONSTANTS CheckRevision, HonorResume, RecheckRun
VARIABLES pc, state, original, replaced, lost, phantom, late
vars == <<pc,state,original,replaced,lost,phantom,late>>
Live == {"on","paused"}
Init == /\ original \in Live /\ state = original /\ pc = "checking"
        /\ replaced = FALSE /\ lost = FALSE /\ phantom = FALSE /\ late = FALSE
Change == /\ pc # "done" /\ ~replaced /\ state # "off"
          /\ state' \in {"paused","off"} /\ replaced' = TRUE
          /\ UNCHANGED <<pc,original,lost,phantom,late>>
Resume == LET won == state = "paused" /\ (~CheckRevision \/ ~replaced)
              offer == won \/ ~HonorResume
          IN /\ pc = "checking" /\ original = "paused"
             /\ state' = IF won THEN "on" ELSE state
             /\ pc' = IF offer THEN "offer" ELSE "done"
             /\ lost' = (won /\ replaced)
             /\ phantom' = (offer /\ ~won)
             /\ UNCHANGED <<original,replaced,late>>
Offer == /\ pc = "checking" /\ original = "on"
         /\ pc' = IF replaced THEN "done" ELSE "offer"
         /\ UNCHANGED <<state,original,replaced,lost,phantom,late>>
Pause == LET won == state \in Live /\ (~CheckRevision \/ ~replaced)
         IN /\ pc = "checking" /\ pc' = "done"
            /\ state' = IF won THEN "paused" ELSE state
            /\ lost' = (won /\ replaced)
            /\ UNCHANGED <<original,replaced,phantom,late>>
Dispatch == /\ pc = "offer" /\ pc' = "done"
            /\ late' = (replaced /\ ~RecheckRun)
            /\ UNCHANGED <<state,original,replaced,lost,phantom>>
Next == Change \/ Resume \/ Offer \/ Pause \/ Dispatch
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ pc \in {"checking","offer","done"} /\ original \in Live
          /\ state \in Live \cup {"off"} /\ replaced \in BOOLEAN
          /\ lost \in BOOLEAN /\ phantom \in BOOLEAN /\ late \in BOOLEAN
RetainDecision == ~lost
OnlyWinners == ~phantom
CurrentAtDispatch == ~late
Done == <>(pc = "done")
=============================================================================
