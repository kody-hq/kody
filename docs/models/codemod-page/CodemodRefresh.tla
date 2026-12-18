------------------------------ MODULE CodemodRefresh ------------------------------
(* runAndRefreshCodemods, usePageQuery and RunHistoryPanel. A page
   saved changes before a step failed. TanStack can resolve invalidation
   while a subscribed refetch fails and the old history remains visible. *)
CONSTANTS RefreshOnError, KeepCause, ObserveQuery
VARIABLES gate, refresh, error, warning
vars == <<gate,refresh,error,warning>>
Init == /\ gate = "running" /\ refresh = "idle" /\ error = "none" /\ warning = FALSE
Fail == /\ gate = "running" /\ error' = "step"
        /\ gate' = IF RefreshOnError THEN "waiting" ELSE "open"
        /\ refresh' = IF RefreshOnError THEN "pending" ELSE "idle"
        /\ UNCHANGED warning
Reconcile == /\ refresh = "pending" /\ refresh' \in {"ok","rejected","stale"}
             /\ gate' = "open"
             /\ error' = IF KeepCause \/ refresh' # "rejected" THEN "step" ELSE "refresh"
             /\ warning' = (refresh' = "rejected" \/ (refresh' = "stale" /\ ObserveQuery))
Next == Fail \/ Reconcile
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ gate \in {"running","waiting","open"}
          /\ refresh \in {"idle","pending","ok","rejected","stale"}
          /\ error \in {"none","step","refresh"} /\ warning \in BOOLEAN
HistoryReady == gate = "open" => refresh \in {"ok","rejected","stale"}
ExplainFailure == gate = "open" => error = "step"
WarnWhenStale == refresh \in {"rejected","stale"} => warning
Available == <>(gate = "open")
=============================================================================
