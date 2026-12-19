------------------------------ MODULE UsernameChoice ------------------------------
(* username.availability_ui in client/routes/username-availability-state.ts.
   See its .node.test.ts and client/ui-actor.node.test.ts. The live field in
   username-choice-field.tsx uses a query keyed by the trimmed draft. Each
   distinct draft starts one check. A returns available and B returns taken.
   An old request can still complete after replacement, clear or local error. *)
CONSTANTS MatchRequest, RetireOnEdit, ShowChecking
VARIABLES draft, pending, watching, view
vars == <<draft, pending, watching, view>>
Names == {"A","B"}
LocalViews == {"idle","invalid"}
Outcome(name) == IF name = "A" THEN "available" ELSE "taken"
Init == /\ draft = "A" /\ pending = {"A"} /\ watching = "A" /\ view = "checking"
Replace == /\ draft = "A" /\ draft' = "B" /\ watching' = "B"
           /\ pending' = pending \cup {"B"}
           /\ view' = IF ShowChecking THEN "checking" ELSE view
Edit(kind) == /\ draft \in Names /\ kind \in LocalViews
              /\ draft' = kind /\ view' = kind
              /\ watching' = IF RetireOnEdit THEN "none" ELSE watching
              /\ UNCHANGED pending
Reply(name) == /\ name \in pending /\ pending' = pending \ {name}
               /\ IF watching # "none" /\ (name = watching \/ ~MatchRequest)
                  THEN /\ view' = Outcome(name) /\ watching' = "none"
                  ELSE UNCHANGED <<view,watching>>
               /\ UNCHANGED draft
Next == Replace \/ (\E kind \in LocalViews : Edit(kind)) \/ (\E name \in pending : Reply(name))
Spec == Init /\ [][Next]_vars
TypeOK == /\ draft \in (Names \cup LocalViews) /\ pending \subseteq Names
          /\ watching \in {"A","B","none"}
          /\ view \in {"idle","invalid","checking","available","taken"}
CheckingOnly == draft \in pending => view = "checking"
LocalEditWins == draft \in LocalViews => view = draft
RightAnswer == (draft \in Names /\ draft \notin pending) => view = Outcome(draft)
=============================================================================
