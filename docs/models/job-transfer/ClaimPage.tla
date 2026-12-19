------------------------------ MODULE ClaimPage ------------------------------
(* listClaimableDueJobs. Each group of pending jobs fills a page.
   Two stalled transfers (one awaiting rollback), then an ordinary
   short-lived job. The clock expires that last job at the next wake.
   Also allow an earlier Jobs Worker to omit the owner marker at
   either RPC boundary, even for a temporarily transferred job. *)
CONSTANTS ReadAgain, FilterTransfers, RequireListMarker, RequireClaimMarker
VARIABLES phase, backlog, listed, claimed, ran, tried, reads
vars == <<phase,backlog,listed,claimed,ran,tried,reads>>
Init == /\ phase = "first" /\ backlog \in BOOLEAN
        /\ listed \in BOOLEAN /\ claimed \in BOOLEAN
        /\ ran = FALSE /\ tried = FALSE /\ reads = "none"
First == /\ phase = "first" /\ reads' = "one"
         /\ phase' = IF ~listed THEN (IF RequireListMarker THEN "done" ELSE "claim")
                     ELSE (IF backlog THEN (IF ReadAgain THEN "retry" ELSE "done")
                           ELSE "claim")
         /\ UNCHANGED <<backlog,listed,claimed,ran,tried>>
Retry == /\ phase = "retry" /\ reads' = "two"
         /\ phase' = IF FilterTransfers THEN "claim" ELSE "done"
         /\ UNCHANGED <<backlog,listed,claimed,ran,tried>>
Claim == /\ phase = "claim" /\ phase' = "done" /\ tried' = TRUE
         /\ ran' = (claimed \/ ~RequireClaimMarker)
         /\ UNCHANGED <<backlog,listed,claimed,reads>>
Next == First \/ Retry \/ Claim
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"first","retry","claim","done"}
          /\ reads \in {"none","one","two"} /\ backlog \in BOOLEAN
          /\ listed \in BOOLEAN /\ claimed \in BOOLEAN
          /\ ran \in BOOLEAN /\ tried \in BOOLEAN
KnownList == tried => listed
KnownClaim == ran => claimed
NextJob == (phase = "done" /\ listed /\ claimed) => ran
Bounded == reads = "two" => (backlog /\ listed)
Done == <>(phase = "done")
=============================================================================
