------------------------------ MODULE HandleFeedback ------------------------------
(* organizationHandleFeedback. A rejected organization creation offers
   to restore handle A. Edits retire feedback even if A is retyped. *)
EXTENDS Naturals
CONSTANTS CompareDraft, BlockWhilePending
VARIABLES revision, pending, offered
vars == <<revision,pending,offered>>
Init == /\ revision = 0 /\ pending = TRUE /\ offered = FALSE
Edit == /\ revision < 2 /\ (~pending \/ ~BlockWhilePending)
        /\ revision' = revision + 1
        /\ offered' = (~pending /\ ~CompareDraft /\ revision' = 2)
        /\ UNCHANGED pending
Reject == /\ pending /\ pending' = FALSE
          /\ offered' = (revision = 0 \/ (~CompareDraft /\ revision = 2))
          /\ UNCHANGED revision
Next == Edit \/ Reject
Spec == Init /\ [][Next]_vars
TypeOK == /\ revision \in 0..2 /\ pending \in BOOLEAN /\ offered \in BOOLEAN
SameSubmission == offered => revision = 0
PendingStable == pending => revision = 0
=============================================================================
