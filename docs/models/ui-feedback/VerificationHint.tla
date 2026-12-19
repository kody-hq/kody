------------------------------ MODULE VerificationHint ------------------------------
(* email_verification.feedback in client/routes/email-verification-state.ts
   and its .node.test.ts. In start/pages/pending-verification.tsx, two clicks
   can request a resend or a status check. Each accepted request supplies a
   hint or returns no result (CANCEL). Model the controls and their feedback
   only. Background delivery polling and navigation run separately. *)
EXTENDS Naturals
CONSTANTS Exclusive, ClearHint, CancelToIdle
VARIABLES phase, hint, attempts, outstanding
vars == <<phase, hint, attempts, outstanding>>
Busy == {"sending","checking"}
Hints == {"success","error"}
Init == /\ phase = "idle" /\ hint = "none" /\ attempts = 0 /\ outstanding = 0
Start(op) == /\ op \in Busy /\ attempts < 2 /\ (phase \notin Busy \/ ~Exclusive)
             /\ phase' = op /\ attempts' = attempts + 1 /\ outstanding' = outstanding + 1
             /\ hint' = IF ClearHint THEN "none" ELSE hint
Reply(result) == /\ outstanding > 0 /\ result \in Hints
                 /\ phase' = result /\ hint' = result
                 /\ outstanding' = outstanding - 1 /\ UNCHANGED attempts
Cancel == /\ outstanding > 0 /\ outstanding' = outstanding - 1
          /\ phase' = IF CancelToIdle THEN "idle" ELSE phase
          /\ hint' = "none" /\ UNCHANGED attempts
Next == (\E op \in Busy : Start(op)) \/ (\E result \in Hints : Reply(result)) \/ Cancel
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in (Busy \cup Hints \cup {"idle"})
          /\ hint \in (Hints \cup {"none"}) /\ attempts \in 0..2 /\ outstanding \in 0..2
OneOperation == outstanding <= 1
CleanStart == phase \in Busy => hint = "none"
SpinnerHasWork == phase \in Busy => outstanding > 0
=============================================================================
