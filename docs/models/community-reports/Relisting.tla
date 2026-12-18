------------------------------ MODULE Relisting ------------------------------
(* A listing was reactivated after one earlier resolved report.
   Capture the closed count before releasing its URL. A new action can
   finish before the release write, or while the publisher is failing.
   Pending actions are handled separately in ModerationRollback. *)
EXTENDS Naturals
CONSTANTS CompareHistory, CheckBefore, CheckAfter
VARIABLES stage, decisions, active, stale
vars == <<stage,decisions,active,stale>>
Init == /\ stage = "release" /\ decisions = 1 /\ active = TRUE /\ stale = FALSE
Decide == /\ stage # "done" /\ decisions = 1 /\ decisions' = 2
          /\ active' = FALSE /\ UNCHANGED <<stage,stale>>
Release == LET replace == ~CheckBefore \/ active
           IN /\ stage = "release" /\ stage' = IF replace THEN "restore" ELSE "done"
              /\ active' = FALSE /\ stale' = (replace /\ ~active)
              /\ UNCHANGED decisions
Restore == /\ stage = "restore" /\ stage' = "done"
           /\ active' = (~CheckAfter \/ (CompareHistory /\ decisions = 1))
           /\ UNCHANGED <<decisions,stale>>
Next == Decide \/ Release \/ Restore
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"release","restore","done"} /\ decisions \in 1..2
          /\ active \in BOOLEAN /\ stale \in BOOLEAN
Own == ~stale
KeepOld == (stage = "done" /\ decisions = 1) => active
HonorNew == (stage = "done" /\ decisions = 2) => ~active
Done == <>(stage = "done")
=============================================================================
