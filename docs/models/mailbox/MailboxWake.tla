------------------------------ MODULE MailboxWake ------------------------------
(* MailboxMaintenanceCommands.alarm. A batch consumes the wake.
   Capacity one represents the fixed provider repair page. A failed
   repair is backlogged with backoff. Expiry can advance across an await.
   Values are ordered time buckets: 0 overdue, 1 continuation, 2 future,
   3 external sweep, 4 idle. *)
EXTENDS Naturals
CONSTANTS WakeOverflow, RefreshAfterDelete, SeparateHint, BackOffRepair
VARIABLES stage, reason, hint, repair, expiry, alarm
vars == <<stage,reason,hint,repair,expiry,alarm>>
Init == /\ stage = "armed" /\ reason \in {"overflow","expires","failed","future"}
        /\ hint \in BOOLEAN /\ repair = 0 /\ expiry = 2 /\ alarm = 0
Fire == /\ stage = "armed" /\ stage' = "deleting" /\ alarm' = 4
        /\ repair' = CASE reason = "overflow" -> 0
                       [] reason = "failed" -> IF BackOffRepair THEN 2 ELSE 0
                       [] OTHER -> 4
        /\ UNCHANGED <<expiry,reason,hint>>
Delete == /\ stage = "deleting" /\ stage' = "schedule"
          /\ expiry' = IF reason = "expires" THEN 0 ELSE expiry
          /\ UNCHANGED <<repair,reason,hint,alarm>>
Sooner(a,b) == IF a < b THEN a ELSE b
Schedule ==
    /\ stage = "schedule" /\ stage' = "settled"
    /\ LET p == IF repair = 0 /\ WakeOverflow THEN 1 ELSE repair
           m == IF expiry = 0 /\ RefreshAfterDelete THEN 1 ELSE expiry
           h == IF hint THEN (IF SeparateHint THEN 3 ELSE 0) ELSE 4
           due == Sooner(Sooner(p,m),h)
       IN alarm' = IF due = 0 THEN 4 ELSE due
    /\ UNCHANGED <<reason,hint,repair,expiry>>
Next == Fire \/ Delete \/ Schedule
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"armed","deleting","schedule","settled"}
          /\ reason \in {"overflow","expires","failed","future"} /\ hint \in BOOLEAN
          /\ repair \in 0..4 /\ expiry \in 0..2 /\ alarm \in 0..4
Drain == stage = "settled" /\ ~hint /\ reason = "overflow" => alarm = 1
CatchExpiry == stage = "settled" /\ ~hint /\ reason = "expires" => alarm = 1
LocalDeadline == stage = "settled" /\ hint /\ reason = "future" => alarm = 2
NoStorm == stage = "settled" /\ ~hint /\ reason = "failed" => alarm = 2
Done == <>(stage = "settled")
=============================================================================
