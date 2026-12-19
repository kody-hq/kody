------------------------------ MODULE PushLease ------------------------------
(* settleFollowPushWindow and the deliveryOwnershipSql checks used by
   saveFollowPushOutcome, markFollowDeliverySkip and recordRecentUpdate.
   An interrupted owner may resume after a replacement or a pause/resume. *)
CONSTANTS Exclusive, OwnEffect, OwnRelease, OwnWindow, LiveFollow
VARIABLES owner, first, second, live, result, effect, effectOwner, finishedBy
vars == <<owner,first,second,live,result,effect,effectOwner,finishedBy>>
Init == /\ owner = "a" /\ first = "running" /\ second = "idle"
        /\ live = TRUE /\ result = "queued" /\ effect = "none"
        /\ effectOwner = "none" /\ finishedBy = "none"
Expire == /\ first = "running" /\ first' = "expired"
          /\ UNCHANGED <<owner,second,live,result,effect,effectOwner,finishedBy>>
Reauthorize == /\ live /\ first # "done" /\ live' = FALSE
               /\ UNCHANGED <<owner,first,second,result,effect,effectOwner,finishedBy>>
Claim == /\ second = "idle" /\ result = "queued"
         /\ (~Exclusive \/ first = "expired" \/ owner = "none")
         /\ owner' = "b" /\ second' = IF first = "running" THEN "overlap" ELSE "running"
         /\ UNCHANGED <<first,live,result,effect,effectOwner,finishedBy>>
FirstTail ==
    /\ first # "done" /\ first' = "done"
    /\ effect' = IF (owner = "a" \/ ~OwnEffect) /\ (live \/ ~LiveFollow)
                 THEN (IF live THEN "recent" ELSE "stale") ELSE "none"
    /\ effectOwner' = owner
    /\ result' = IF owner = "a" \/ ~OwnWindow THEN "complete" ELSE result
    /\ finishedBy' = IF result' = "complete" THEN "a" ELSE finishedBy
    /\ owner' = IF owner = "a" \/ ~OwnRelease THEN "none" ELSE owner
    /\ UNCHANGED <<second,live>>
Next == Expire \/ Reauthorize \/ Claim \/ FirstTail
Spec == Init /\ [][Next]_vars
TypeOK == /\ owner \in {"a","b","none"} /\ first \in {"running","expired","done"}
          /\ second \in {"running","idle","overlap"} /\ live \in BOOLEAN
          /\ result \in {"queued","complete"} /\ effect \in {"none","stale","recent"}
          /\ effectOwner \in {"none","a","b"} /\ finishedBy \in {"none","a"}
NoOverlap == second # "overlap"
OnlyOwnerWrites == effect # "none" => effectOwner = "a"
KeepLease == second = "running" => owner = "b"
CurrentCompletion == second = "running" => finishedBy # "a"
NoLateEntry == effect # "stale"
=============================================================================
