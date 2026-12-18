------------------------------ MODULE FeedbackRetry ------------------------------
(* updatePlatformFeedbackForAdmin and recordPlatformFeedbackFollowUpForAdmin.
   Competing reviewers can close, reopen, and close again before a write.
   Read and retry keep their original intent. A "note" here identifies its
   writer, not the note contents. v counts competing revisions. *)
EXTENDS Naturals
CONSTANTS CheckRevision, KeepTriageIntent, KeepCycle, KeepWinner
VARIABLES stage, request, status, cycle, v, seen, writer, writtenIn
vars == <<stage,request,status,cycle,v,seen,writer,writtenIn>>

Init == /\ stage = "first" /\ status \in {"triaged","closed"}
        /\ request \in (IF status = "closed" THEN {"follow","reopen"}
                         ELSE {"triage","resolve"})
        /\ cycle = 0 /\ v = 0 /\ seen = 0 /\ writer = "none" /\ writtenIn = 0
OtherReviewer ==
    /\ stage # "done" /\ v < 3 /\ (status = "triaged" \/ cycle = 0)
    /\ status' = IF status = "closed" THEN "triaged" ELSE "closed"
    /\ cycle' = IF status = "closed" THEN 1 ELSE cycle
    /\ writer' = IF status = "closed" THEN "winner" ELSE writer
    /\ v' = v + 1
    /\ UNCHANGED <<stage,request,seen,writtenIn>>
Conflict ==
    /\ stage \in {"first","retry"} /\ CheckRevision /\ seen # v
    /\ stage' = IF stage = "first" THEN "reread" ELSE "done"
    /\ UNCHANGED <<request,status,cycle,v,seen,writer,writtenIn>>
Reread == /\ stage = "reread" /\ stage' = "retry" /\ seen' = v
          /\ UNCHANGED <<request,status,cycle,v,writer,writtenIn>>

(* An already completed reopen is a no-op even though "triage" can also
   edit an open note. A follow-up edits only a closed report. *)
Allowed ==
    IF request = "reopen" /\ cycle = 1 /\ status = "triaged" THEN ~KeepWinner
    ELSE /\ (~KeepCycle \/ cycle = 0)
         /\ (~KeepTriageIntent \/ request # "triage" \/ status # "closed")
         /\ (request # "follow" \/ status = "closed")
         /\ (request # "resolve" \/ status = "triaged")
Write ==
    /\ stage \in {"first","retry"} /\ (~CheckRevision \/ seen = v)
    /\ stage' = "done"
    /\ LET apply == seen # v \/ Allowed
           triage == request \in {"triage","reopen"}
       IN /\ status' = IF apply THEN (IF triage THEN "triaged" ELSE "closed") ELSE status
          /\ cycle' = IF apply /\ triage /\ status = "closed" THEN cycle + 1 ELSE cycle
          /\ writer' = IF apply THEN "caller" ELSE writer
          /\ writtenIn' = IF apply THEN cycle ELSE writtenIn
    /\ UNCHANGED <<request,v,seen>>
Next == OtherReviewer \/ Conflict \/ Reread \/ Write
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"first","retry","reread","done"}
          /\ request \in {"follow","reopen","triage","resolve"}
          /\ status \in {"triaged","closed"} /\ cycle \in 0..2
          /\ v \in 0..3 /\ seen \in 0..3 /\ writtenIn \in 0..1
          /\ writer \in {"none","caller","winner"}
FreshRevision == writer = "caller" => v = seen
ExplicitReopen == writer = "caller" /\ v = seen /\ request = "triage" => cycle = writtenIn
SameCycle == writer = "caller" /\ v = seen /\ (cycle = 2 \/ request \in {"triage","resolve","follow"}) => writtenIn = 0
KeepReopenNote == writer = "caller" /\ v = seen /\ request = "reopen" /\ cycle = 1 => writtenIn = 0
Done == <>(stage = "done")
=============================================================================
