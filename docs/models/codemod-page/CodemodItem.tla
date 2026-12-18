------------------------------ MODULE CodemodItem ------------------------------
(* runPackageCodemodPage / processRevertStep. Both candidates A and B
   came from the original listing. A may already have published when the
   run stops. Save that result, but do not start B under the old run. *)
EXTENDS Naturals
CONSTANTS CheckBeforeWork, CheckEveryItem
VARIABLES run, page, issued, recorded, stale
vars == <<run, page, issued, recorded, stale>>
Init == /\ run = "first" /\ page = "ready"
        /\ issued = 0 /\ recorded = 0 /\ stale = FALSE
Stop == /\ run = "first" /\ run' = "stopped"
        /\ UNCHANGED <<page,issued,recorded,stale>>
Resume == /\ run = "stopped" /\ run' = "new"
          /\ UNCHANGED <<page,issued,recorded,stale>>
Current == run = "first"
Allow == Current \/ ~CheckBeforeWork \/ (issued > 0 /\ ~CheckEveryItem)
Begin == /\ page = "ready" /\ issued < 2
         /\ page' = IF Allow THEN "working" ELSE "done"
         /\ issued' = IF Allow THEN issued + 1 ELSE issued
         /\ stale' = (stale \/ (Allow /\ ~Current))
         /\ UNCHANGED <<run,recorded>>
Persist == /\ page = "working"
           /\ recorded' = issued
           /\ page' = IF issued = 2 THEN "done" ELSE "ready"
           /\ UNCHANGED <<run,issued,stale>>
Next == Stop \/ Resume \/ Begin \/ Persist
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ run \in {"first","stopped","new"}
          /\ page \in {"ready","working","done"}
          /\ recorded \in 0..2 /\ issued \in 0..2 /\ stale \in BOOLEAN
CurrentItem == ~stale
AllResults == <>(page = "done" /\ issued = recorded)
=============================================================================
