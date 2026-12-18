------------------------------ MODULE DraftReceipt ------------------------------
(* The report submission captures an edit revision and route identity.
   Typing A, B, A during reconciliation must retain the final A, even if
   the text again matches the submitted reason. *)
EXTENDS Naturals
CONSTANTS CheckEdit, CheckRoute
VARIABLES revision, samePage, pending, draft, feedback
vars == <<revision,samePage,pending,draft,feedback>>
Init == /\ revision = 0 /\ samePage = TRUE /\ pending = TRUE
        /\ draft = "A" /\ feedback = FALSE
Edit == /\ pending /\ revision < 2 /\ revision' = revision + 1
        /\ draft' = IF draft = "A" THEN "B" ELSE "A"
        /\ UNCHANGED <<samePage,pending,feedback>>
Navigate == /\ pending /\ samePage /\ samePage' = FALSE /\ draft' = "B"
            /\ UNCHANGED <<revision,pending,feedback>>
Settle == /\ pending /\ pending' = FALSE
          /\ feedback' = ((~CheckEdit \/ revision = 0) /\ (~CheckRoute \/ samePage))
          /\ draft' = IF feedback' THEN "empty" ELSE draft
          /\ UNCHANGED <<revision,samePage>>
Next == Edit \/ Navigate \/ Settle
Spec == Init /\ [][Next]_vars /\ WF_vars(Settle)
TypeOK == /\ revision \in 0..2 /\ samePage \in BOOLEAN /\ pending \in BOOLEAN
          /\ draft \in {"empty","A","B"} /\ feedback \in BOOLEAN
KeepDraft == (revision # 0 \/ ~samePage) => (~feedback /\ draft # "empty")
Settled == <>~pending
=============================================================================
