------------------------------ MODULE TransferJob ------------------------------
(* runOrgResourceTransfer records a job's caller context to undo the
   move across two databases. A source edit between the read and the
   transfer changes that context, even when timestamps happen to tie.
   A reply to the move can be lost. Edits staged by the temporary
   owner must wait until the organization commits its decision. *)
CONSTANTS MatchContext, WaitForCommit, SaveUndo
VARIABLES stage, owner, context, edited, moved
vars == <<stage,owner,context,edited,moved>>
Init == /\ stage = "saved" /\ owner = "source" /\ context = "initial"
        /\ edited = "none" /\ moved = FALSE
EditSource == /\ stage = "saved" /\ edited = "none"
              /\ edited' = "source" /\ context' = "sourceEdit"
              /\ UNCHANGED <<stage,owner,moved>>
Move == LET accept == ~MatchContext \/ context = "initial"
        IN /\ stage = "saved" /\ stage' = IF accept THEN "pending" ELSE "rejected"
           /\ moved' = accept
           /\ owner' = IF accept THEN "target" ELSE owner
           /\ context' = IF accept THEN "transferred" ELSE context
           /\ UNCHANGED edited
EditTarget == /\ stage \in {"pending","committed"} /\ edited = "none"
              /\ (~WaitForCommit \/ stage = "committed")
              /\ context' = "targetEdit" /\ edited' = "target"
              /\ UNCHANGED <<owner,stage,moved>>
Commit == /\ stage = "pending" /\ stage' = "committed"
          /\ UNCHANGED <<owner,context,edited,moved>>
Abort == /\ stage = "pending" /\ stage' = "aborted"
         /\ owner' = IF SaveUndo THEN "source" ELSE owner
         /\ context' = IF SaveUndo THEN "initial" ELSE context
         /\ UNCHANGED <<edited,moved>>
Next == EditSource \/ Move \/ EditTarget \/ Commit \/ Abort
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"saved","rejected","pending","committed","aborted"}
          /\ owner \in {"source","target"} /\ moved \in BOOLEAN
          /\ context \in {"initial","transferred","sourceEdit","targetEdit"}
          /\ edited \in {"none","source","target"}
SourceEditKept == edited = "source" => (~moved /\ context = "sourceEdit")
TargetEditKept == edited = "target" => context = "targetEdit"
Undone == stage = "aborted" => (owner = "source" /\ context = "initial")
Decided == <>(stage \in {"rejected","committed","aborted"})
=============================================================================
