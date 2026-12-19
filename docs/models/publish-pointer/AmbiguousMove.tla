------------------------------ MODULE AmbiguousMove ------------------------------
(* external-publish.ts and repo-session-do.ts share a commit-scoped KV
   key across retries. D1 can commit and lose the response or reject.
   A successful retry can follow a stale cleanup read. *)
CONSTANTS RetainAfterError
VARIABLES snapshot, pointer, writer, retry
vars == <<snapshot,pointer,writer,retry>>
Init == /\ snapshot = TRUE /\ pointer = "previous"
        /\ writer = "move" /\ retry = "idle"
Error == /\ writer = "move" /\ writer' = "error" /\ retry = "idle"
         /\ pointer' \in {"previous","new"} /\ UNCHANGED <<snapshot,retry>>
Inspect == /\ writer = "error"
           /\ writer' = IF RetainAfterError \/ pointer = "new" THEN "done" ELSE "deleting"
           /\ UNCHANGED <<snapshot,pointer,retry>>
StaleDelete == /\ writer = "deleting" /\ writer' = "done" /\ snapshot' = FALSE
               /\ UNCHANGED <<pointer,retry>>
Prepare == /\ writer # "move" /\ retry = "idle" /\ retry' = "ready"
           /\ snapshot' = TRUE /\ UNCHANGED <<pointer,writer>>
Publish == /\ retry = "ready" /\ retry' = "done" /\ pointer' = "new"
           /\ UNCHANGED <<snapshot,writer>>
Next == Error \/ Inspect \/ StaleDelete \/ Prepare \/ Publish
Spec == Init /\ [][Next]_vars
TypeOK == /\ snapshot \in BOOLEAN /\ pointer \in {"previous","new"}
          /\ writer \in {"move","error","deleting","done"}
          /\ retry \in {"idle","ready","done"}
SnapshotPresent == pointer = "new" => snapshot
=============================================================================
