------------------------------ MODULE JobUndo ------------------------------
(* runOrgResourceTransfer, transferJobRowsOwner, rollbackJobRowOwner and
   cleanupOrgTransferStaging. A guest merge fails before its APP_DB commit.
   The job move can still be in flight or the target can hold a live
   lease or be between attempts. The target eventually stops claiming. *)
CONSTANTS SaveUndo, ReturnRetry, RespectClaim, FenceLateMove, WaitForReturn
VARIABLES phase, move, owner, claim, aborted, saved, snapshot
vars == <<phase,move,owner,claim,aborted,saved,snapshot>>
Init == /\ phase = "applying" /\ move = "flight" /\ owner = "source"
        /\ claim = "none" /\ aborted = FALSE /\ saved = SaveUndo /\ snapshot = "waiting"
Move == /\ move = "flight" /\ move' = "settled"
        /\ owner' = IF aborted /\ FenceLateMove THEN owner ELSE "target"
        /\ UNCHANGED <<phase,claim,aborted,saved,snapshot>>
Claim == /\ owner = "target" /\ claim = "none"
         /\ claim' = "live" /\ UNCHANGED <<phase,move,owner,aborted,saved,snapshot>>
Expire == /\ claim = "live" /\ claim' = "retry"
          /\ UNCHANGED <<phase,move,owner,aborted,saved,snapshot>>
Fail == /\ phase = "applying" /\ phase' = "aborting"
        /\ UNCHANGED <<move,owner,claim,aborted,saved,snapshot>>
Undo == /\ phase = "aborting" /\ aborted' = TRUE
        /\ IF saved /\ claim = "live" /\ RespectClaim
              THEN /\ ~aborted /\ UNCHANGED <<phase,owner,saved>>
              ELSE /\ phase' = "done" /\ saved' = FALSE
                   /\ owner' = IF saved /\ (claim # "retry" \/ ReturnRetry)
                                 THEN "source" ELSE owner
        /\ UNCHANGED <<move,claim,snapshot>>
(* The guest retries as soon as the previous apply releases its reservation.
   Taking a new snapshot without the source job could strand that job after
   a second attempt moves its package and deletes the guest. *)
RetryPlan == /\ phase # "applying" /\ snapshot = "waiting"
             /\ (~WaitForReturn \/ ~saved)
             /\ snapshot' = owner
             /\ UNCHANGED <<phase,move,owner,claim,aborted,saved>>
Next == Move \/ Claim \/ Expire \/ Fail \/ Undo \/ RetryPlan
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"applying","aborting","done"} /\ move \in {"flight","settled"}
          /\ owner \in {"source","target"} /\ claim \in {"none","live","retry"}
          /\ aborted \in BOOLEAN /\ saved \in BOOLEAN
          /\ snapshot \in {"waiting","source","target"}
ReadyForRetry == phase = "done" => snapshot # "target"
RespectLease == claim = "live" => owner = "target"
Restored == phase = "done" => owner = "source"
Returned == <>(phase = "done" /\ move = "settled" /\ owner = "source")
=============================================================================
