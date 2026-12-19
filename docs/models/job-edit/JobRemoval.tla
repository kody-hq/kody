------------------------------ MODULE JobRemoval ------------------------------
(* Package deletion after the first of two jobs has already been
   removed. A replacement, a claim or another handoff can invalidate
   the second job after it was read. The retry sees the current row.
   Only the job cleanup and audit are modeled, not storage deletion. *)
CONSTANTS CompareRow, ConfirmRemoval, KeepSource, RefreshPartial
VARIABLES phase, row, source, reported, refreshed
vars == <<phase,row,source,reported,refreshed>>
Init == /\ phase = "read" /\ row = "old" /\ source = TRUE
        /\ reported = {} /\ refreshed = FALSE
Edit == /\ phase = "read" /\ row = "old" /\ row' = "changed"
        /\ UNCHANGED <<phase,source,reported,refreshed>>
Remove == LET ok == (row = "old" \/ ~CompareRow)
          IN /\ phase = "read" /\ phase' = IF ok THEN "finished" ELSE "retry"
             /\ row' = IF ok THEN (IF row = "old" THEN "none" ELSE "lost") ELSE row
             /\ source' = (~ok /\ KeepSource)
             /\ reported' = IF ok \/ ~ConfirmRemoval THEN {"first","old"} ELSE {"first"}
             /\ refreshed' = (ok \/ RefreshPartial)
Retry == /\ phase = "retry" /\ source /\ phase' = "finished" /\ source' = FALSE
         /\ row' = "none" /\ reported' = reported \cup {"changed"}
         /\ refreshed' = TRUE
Next == Edit \/ Remove \/ Retry
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"read","retry","finished"} /\ row \in {"old","changed","none","lost"}
          /\ source \in BOOLEAN /\ reported \subseteq {"first","old","changed"}
          /\ refreshed \in BOOLEAN
PreserveReplacement == row # "lost"
Accurate == phase = "retry" => reported = {"first"}
ScheduleSynced == phase = "retry" => refreshed
Finished == <>(phase = "finished")
=============================================================================
