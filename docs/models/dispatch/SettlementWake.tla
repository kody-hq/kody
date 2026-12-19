------------------------------ MODULE SettlementWake ------------------------------
(* #settleQueuedFailure. A job update is pending. The alarm fires before
   its response arrives, or a parent joins before the original
   alarm write finishes. That first write can also fail. *)
CONSTANTS RearmAlarm, RearmJoin
VARIABLES active, pending, alarm, event
vars == <<active,pending,alarm,event>>
Init == /\ active = TRUE /\ pending = TRUE /\ alarm \in BOOLEAN /\ event = "none"
AlarmDuring == /\ active /\ alarm /\ event = "none"
               /\ event' = "alarm" /\ alarm' = RearmAlarm
               /\ UNCHANGED <<active,pending>>
JoinDuring == /\ active /\ ~alarm /\ event = "none"
              /\ event' = "join" /\ alarm' = RearmJoin
              /\ UNCHANGED <<active,pending>>
(* The pending job update fails, or the original alarm write fails
   before the owner can read the parent. The next write can finish. *)
Return == /\ active /\ event # "none" /\ active' = FALSE
          /\ UNCHANGED <<event,pending,alarm>>
Retry == /\ ~active /\ pending /\ alarm
         /\ pending' = FALSE /\ alarm' = FALSE /\ UNCHANGED <<active,event>>
Next == AlarmDuring \/ JoinDuring \/ Return \/ Retry
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ active \in BOOLEAN /\ pending \in BOOLEAN /\ alarm \in BOOLEAN
          /\ event \in {"none","alarm","join"}
Recoverable == pending => active \/ alarm
Finishes == <>~pending
=============================================================================
