------------------------- MODULE ApprovalRequest -------------------------
(* enqueuePackageApprovalRequest in approval-requests-repo.ts. Two
   publishers submit the same package, owner, reason, pending commit and
   base commit. Each production call compares revisions and returns the
   pending row in one D1 batch; Read is only a model shortcut. *)
CONSTANT CompareRevision
Publishers == {"A","B"}
VARIABLES slot, pc, reply
vars == <<slot, pc, reply>>
Init == /\ slot = "none"
        /\ pc = [p \in Publishers |-> "read"]
        /\ reply = [p \in Publishers |-> "none"]
Read(p) == /\ pc[p] = "read"
           /\ pc' = [pc EXCEPT ![p] = IF slot = "none" THEN "batch" ELSE "done"]
           /\ reply' = [reply EXCEPT ![p] = slot]
           /\ UNCHANGED slot
Batch(p) == /\ pc[p] = "batch"
            /\ pc' = [pc EXCEPT ![p] = "done"]
            /\ slot' = IF CompareRevision /\ slot # "none" THEN slot ELSE p
            /\ reply' = [reply EXCEPT ![p] = slot']
Next == \E p \in Publishers : Read(p) \/ Batch(p)
Spec == Init /\ [][Next]_vars
TypeOK == /\ slot \in Publishers \cup {"none"}
          /\ reply \in [Publishers -> Publishers \cup {"none"}]
          /\ pc \in [Publishers -> {"read","batch","done"}]
StableId == \A p \in Publishers : pc[p] = "done" => reply[p] = slot
========================================================================
