------------------------------ MODULE ValueReceipt ------------------------------
(* CopyTextForValue and approve-publish key their actors to the resource
   shown. A late clipboard promise, success timer or publish completion
   from A should have no effect on B, even if A already succeeded. *)
CONSTANTS ScopeActor
VARIABLES visible, active, receipt
vars == <<visible,active,receipt>>
Init == /\ visible = "A" /\ active = "A" /\ receipt = "none"
Switch == /\ visible = "A" /\ visible' = "B"
          /\ IF ScopeActor THEN /\ active' = "none" /\ receipt' = "none"
             ELSE UNCHANGED <<active,receipt>>
Finish == /\ active # "none" /\ receipt' = active /\ active' = "none"
          /\ UNCHANGED visible
Next == Switch \/ Finish
Spec == Init /\ [][Next]_vars
TypeOK == /\ visible \in {"A","B"} /\ active \in {"none","A"} /\ receipt \in {"none","A"}
OwnReceipt == receipt = "none" \/ visible = receipt
=============================================================================
