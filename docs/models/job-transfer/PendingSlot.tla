------------------------------ MODULE PendingSlot ------------------------------
(* listDueJobs, committedJobTransfers, claimJobRow. A target alarm can
   read a due job before APP_DB commits the trigger handoff. It can also
   read an earlier incarnation under this same owner before a round trip.
   A successful claim fences the rollback until the alarm settles. *)
CONSTANTS ReadDecision, MatchHandoff
VARIABLES state, saved, alarm, slot
vars == <<state,saved,alarm,slot>>
Init == /\ state \in {"old","pending"} /\ saved = "none"
        /\ alarm = "list" /\ slot = "due"
List == /\ alarm = "list" /\ state # "source" /\ saved' = state
        /\ alarm' = "check" /\ UNCHANGED <<state,slot>>
Back == /\ state = "old" /\ slot = "due" /\ state' = "pending"
        /\ UNCHANGED <<alarm,saved,slot>>
Check == /\ alarm = "check"
         /\ alarm' = IF ReadDecision /\ saved = "pending" /\ state # "live"
                      THEN "done" ELSE "claim"
         /\ UNCHANGED <<state,saved,slot>>
Claim == LET matches == saved = "old" <=> state = "old"
         IN /\ alarm = "claim" /\ alarm' = "done"
            /\ slot' = IF state = "source" \/ (MatchHandoff /\ ~matches) THEN slot
                       ELSE (IF state = "pending" THEN "skipped" ELSE "run")
            /\ UNCHANGED <<state,saved>>
Decide == /\ state = "pending" /\ state' \in {"live","source"}
          /\ UNCHANGED <<alarm,saved,slot>>
Next == List \/ Back \/ Check \/ Claim \/ Decide
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ state \in {"old","pending","live","source"}
          /\ saved \in {"none","old","pending","live"}
          /\ alarm \in {"list","check","claim","done"} /\ slot \in {"due","run","skipped"}
NoPrematureSkip == slot # "skipped"
ReturnSlot == state = "source" => slot = "due"
Settles == <>(state # "pending" /\ (alarm = "done" \/ state = "source"))
=============================================================================
