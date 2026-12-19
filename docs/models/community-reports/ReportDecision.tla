------------------------------ MODULE ReportDecision ------------------------------
(* resolveCommunityReport: delist and delete both start with an open
   report. A D1 reservation survives a failed listing or KV operation.
   The other reviewer may try to dismiss it or choose the other action. *)
CONSTANTS ReserveFirst, KeepChoice, RespectPending, RequireOpen
VARIABLES status, choice, step, intent, changed, stalled
vars == <<status,choice,step,intent,changed,stalled>>
Actions == {"delete","delist"}
Init == /\ status = "open" /\ choice = "none" /\ step = "idle"
        /\ intent \in Actions /\ changed = "none" /\ stalled = FALSE
Start == /\ step = "idle" /\ (status = "open" \/ ~RequireOpen)
         /\ choice' = IF ReserveFirst THEN intent ELSE choice
         /\ step' = "ready" /\ UNCHANGED <<status,intent,changed,stalled>>
Dismiss == /\ status = "open" /\ (choice = "none" \/ ~RespectPending)
           /\ status' = "dismissed"
           /\ UNCHANGED <<step,choice,intent,changed,stalled>>
Compete == /\ step = "ready" /\ status = "open" /\ ~KeepChoice
           /\ choice' = IF intent = "delist" THEN "delete" ELSE "delist"
           /\ UNCHANGED <<status,step,intent,changed,stalled>>
Fail == /\ step = "ready" /\ ~stalled /\ stalled' = TRUE /\ step' = "retry"
        /\ UNCHANGED <<status,choice,intent,changed>>
Resume == /\ step = "retry" /\ choice = intent /\ status = "open"
          /\ step' = "ready" /\ UNCHANGED <<status,choice,intent,changed,stalled>>
Apply == /\ step = "ready" /\ step' = "applied" /\ changed' = intent
         /\ UNCHANGED <<status,choice,intent,stalled>>
Finish == /\ step = "applied" /\ choice = intent /\ status = "open"
          /\ status' = "resolved" /\ step' = "done" /\ choice' = "none"
          /\ UNCHANGED <<intent,changed,stalled>>
Next == Start \/ Dismiss \/ Compete \/ Fail \/ Resume \/ Apply \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Resume) /\ WF_vars(Apply) /\ WF_vars(Finish)
TypeOK == /\ status \in {"open","resolved","dismissed"}
          /\ step \in {"idle","ready","retry","applied","done"}
          /\ intent \in Actions /\ choice \in (Actions \cup {"none"})
          /\ changed \in (Actions \cup {"none"}) /\ stalled \in BOOLEAN
Reserved == step \in {"ready","retry","applied"} => choice = intent
NoDismissedAction == status = "dismissed" => step = "idle"
Settles == (step = "ready") ~> (status = "resolved")
=============================================================================
