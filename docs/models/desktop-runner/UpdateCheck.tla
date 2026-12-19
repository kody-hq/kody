------------------------------ MODULE UpdateCheck ------------------------------
(* desktop.update_check in packages/desktop/updates.cjs and
   packages/desktop/test/updates.test.cjs.
   One automatic check, up to two manual clicks and the next timer tick.
   The feed reports current or fails, or an offered download fails. For these
   outcomes a manual request gets a dialog. Calls and dialogs eventually
   settle and the next tick arrives. Successful downloads and installation
   are out of scope. *)
EXTENDS Naturals
CONSTANTS HoldPromise, RecordClick, ResetManual
VARIABLES phase, clicks, starts, manual, dialogs
vars == <<phase, clicks, starts, manual, dialogs>>
Init == /\ phase = "feed" /\ clicks = 0 /\ starts = 1
        /\ manual = FALSE /\ dialogs = 0
Click == /\ phase \in {"feed","downloading","dialog"} /\ clicks < 2
         /\ clicks' = clicks + 1
         /\ starts' = IF phase = "feed" \/ HoldPromise THEN starts ELSE starts + 1
         /\ manual' = (manual \/ RecordClick)
         /\ UNCHANGED <<phase,dialogs>>
Download == /\ phase = "feed" /\ phase' = "downloading"
            /\ UNCHANGED <<clicks,starts,manual,dialogs>>
Result == /\ phase \in {"feed","downloading"}
          /\ phase' = IF manual THEN "dialog" ELSE "idle"
          /\ dialogs' = IF manual THEN 1 ELSE 0
          /\ UNCHANGED <<clicks,starts,manual>>
Dismiss == /\ phase = "dialog" /\ phase' = "idle"
           /\ manual' = IF ResetManual THEN FALSE ELSE manual
           /\ UNCHANGED <<clicks,starts,dialogs>>
Tick == /\ phase = "idle" /\ phase' = "retry" /\ starts' = starts + 1
        /\ UNCHANGED <<clicks,manual,dialogs>>
RetryResult == /\ phase = "retry" /\ phase' = "done"
               /\ dialogs' = IF manual THEN dialogs + 1 ELSE dialogs
               /\ manual' = FALSE /\ UNCHANGED <<clicks,starts>>
Next == Click \/ Download \/ Result \/ Dismiss \/ Tick \/ RetryResult
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"feed","downloading","dialog","idle","retry","done"}
          /\ clicks \in 0..2 /\ starts \in 1..4 /\ manual \in BOOLEAN /\ dialogs \in 0..2
OneCheck == starts = (IF phase \in {"retry","done"} THEN 2 ELSE 1)
JoinedFeedback == phase \in {"dialog","idle","retry"} => dialogs = (IF clicks > 0 THEN 1 ELSE 0)
SilentRetry == phase = "done" => dialogs <= 1
NextCheckSettles == <>(phase = "done")
=============================================================================
