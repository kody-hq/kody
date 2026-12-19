------------------------------ MODULE RecoverStage ------------------------------
(* The target MCP hub persisted a server but the coordinator stopped.
   A terminal journal can be consulted by listServerIdsForTransfer or
   during a later import after eviction. Keep untagged stages and stages
   owned by another attempt. A delayed import can arrive after abort. *)
CONSTANTS RecoverAborted, KeepCommitted, CheckAttempt, CheckJournal
VARIABLES decision, phase, stage, replaced, removed
vars == <<decision,phase,stage,replaced,removed>>
Init == /\ decision \in {"committed","aborted","unknown"}
        /\ phase = "read" /\ stage = "prior"
        /\ replaced = FALSE /\ removed = FALSE
Inspect == /\ phase = "read" /\ phase' = "cleanup"
           /\ UNCHANGED <<decision,stage,replaced,removed>>
Replace == /\ phase = "cleanup" /\ decision = "aborted" /\ ~replaced
           /\ replaced' = TRUE /\ stage' = "current"
           /\ UNCHANGED <<decision,phase,removed>>
Clear == LET allowed == IF decision = "aborted" THEN RecoverAborted ELSE ~KeepCommitted
             drop == allowed /\ (~CheckAttempt \/ stage = "prior")
         IN /\ phase = "cleanup" /\ phase' = "late"
            /\ stage' = IF drop THEN "none" ELSE stage
            /\ removed' = drop
            /\ UNCHANGED <<decision,replaced>>
OldRpc == /\ phase = "late" /\ phase' = "done"
          /\ stage' = IF ~CheckJournal /\ stage = "none" THEN "prior" ELSE stage
          /\ UNCHANGED <<decision,replaced,removed>>
Next == Inspect \/ Replace \/ Clear \/ OldRpc
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"read","cleanup","late","done"}
          /\ decision \in {"committed","aborted","unknown"}
          /\ stage \in {"none","prior","current"}
          /\ replaced \in BOOLEAN /\ removed \in BOOLEAN
Preserved == (decision # "aborted" \/ replaced) => ~removed
Freed == (phase = "done" /\ decision = "aborted") => stage # "prior"
Done == <>(phase = "done")
=============================================================================
