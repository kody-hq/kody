------------------------------ MODULE ExportBudget ------------------------------
(* awaitExportReady in d1-export-api.ts. Bound the loop to two polls
   and one restart. A poll can lose the export on the last attempt.
   A restart may complete immediately or issue a new bookmark. Each
   request and its internal retries eventually settle. *)
EXTENDS Naturals
CONSTANTS KeepBudget, BoundRestarts, ReplaceBookmark, AcceptFinal
VARIABLES phase, polls, starts, remaining, bookmark, wrong, missed
vars == <<phase,polls,starts,remaining,bookmark,wrong,missed>>
Replies == {"pending","lost","complete"}
Init == /\ phase \in Replies /\ polls = 0 /\ starts = 0 /\ remaining = 2
        /\ bookmark = 0 /\ wrong = FALSE /\ missed = FALSE
Poll == /\ phase = "pending" /\ remaining > 0 /\ polls' = polls + 1
        /\ remaining' = remaining - 1 /\ wrong' = (bookmark # starts)
        /\ \E reply \in Replies :
             /\ missed' = (reply = "complete" /\ remaining = 1 /\ ~AcceptFinal)
             /\ phase' = IF missed' THEN "limit" ELSE reply
        /\ UNCHANGED <<starts,bookmark>>
Restart == /\ phase = "lost" /\ starts < (IF BoundRestarts THEN 1 ELSE 2)
           /\ starts' = starts + 1 /\ phase' \in Replies
           /\ remaining' = IF KeepBudget THEN remaining ELSE 2
           /\ bookmark' = IF ReplaceBookmark THEN starts' ELSE bookmark
           /\ UNCHANGED <<polls,wrong,missed>>
Stop == /\ ((phase = "pending" /\ remaining = 0)
             \/ (phase = "lost" /\ starts = (IF BoundRestarts THEN 1 ELSE 2)))
        /\ phase' = "limit"
        /\ UNCHANGED <<polls,starts,remaining,bookmark,wrong,missed>>
Next == Poll \/ Restart \/ Stop
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in (Replies \cup {"limit"}) /\ remaining \in 0..2
          /\ polls \in 0..6 /\ starts \in 0..2 /\ bookmark \in 0..2
          /\ wrong \in BOOLEAN /\ missed \in BOOLEAN
PollLimit == polls <= 2
RestartLimit == starts <= 1
CurrentBookmark == ~wrong
FinalResult == ~missed
Stopped == <>(phase \in {"complete","limit"})
=============================================================================
