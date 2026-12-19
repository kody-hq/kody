------------------------------ MODULE SettingsNotice ------------------------------
(* The verification event was enqueued before a verified person changed
   their settings. Model a failed outbox insert and arbitrary dispatch
   order, including retrying the old notice after the new one is gone.
   Subscriber availability is assumed. *)
CONSTANTS RecordChoice, AtomicChoice, CheckSaved
VARIABLES preference, writes, queued, last, outdated, missed
vars == <<preference,writes,queued,last,outdated,missed>>
Changes == {"on","off"}
Init == /\ preference = "unset" /\ writes = "pending"
        /\ queued = {"unset"} /\ last = "none"
        /\ outdated = FALSE /\ missed = FALSE
Save == /\ writes = "pending" /\ writes' = "done" /\ preference' \in Changes
        /\ queued' = IF RecordChoice THEN queued \cup {preference'} ELSE queued
        /\ UNCHANGED <<last,outdated,missed>>
FailOnce == /\ writes = "pending" /\ writes' = "done"
            /\ preference' = IF AtomicChoice THEN preference ELSE "on"
            /\ missed' = ~AtomicChoice /\ UNCHANGED <<queued,last,outdated>>
Drain(e) == LET send == e = preference \/ ~CheckSaved
            IN /\ e \in queued /\ queued' = queued \ {e}
               /\ last' = IF send THEN e ELSE last
               /\ outdated' = (outdated \/ (send /\ e # preference))
               /\ UNCHANGED <<preference,writes,missed>>
Next == Save \/ FailOnce \/ (\E e \in queued: Drain(e))
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ preference \in Changes \cup {"unset"}
          /\ writes \in {"pending","done"} /\ queued \subseteq (Changes \cup {"unset"})
          /\ last \in Changes \cup {"unset","none"}
          /\ outdated \in BOOLEAN /\ missed \in BOOLEAN
NoStaleNotice == ~outdated
OneDecision == ~missed
Current == <>(writes = "done" /\ queued = {} /\ last = preference)
=============================================================================
