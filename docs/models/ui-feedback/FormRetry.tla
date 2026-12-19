------------------------------ MODULE FormRetry ------------------------------
(* The SUBMIT -> RESPONSE_ERROR -> SUBMIT path shared by login,
   username signup, password reset and two-factor UI actors. Start
   after the first error. A pending retry has a new request ID.
   Bound the schedule to one extra click and one delayed response
   carrying the previous ID, as in client/ui-actor.node.test.ts.
   Models form feedback only. No submitted values or server behavior. *)
CONSTANTS Serialize, CurrentReply, ClearMessage
VARIABLES state, message, old, clicked, overlap
vars == <<state,message,old,clicked,overlap>>
Init == /\ state = "error" /\ message = "first" /\ old = TRUE
        /\ clicked = FALSE /\ overlap = FALSE
Retry == /\ state = "error" /\ state' = "submitting"
         /\ message' = IF ClearMessage THEN "none" ELSE message
         /\ UNCHANGED <<old,clicked,overlap>>
Click == /\ state = "submitting" /\ ~clicked /\ clicked' = TRUE
         /\ overlap' = ~Serialize /\ UNCHANGED <<state,message,old>>
Delayed == /\ state = "submitting" /\ old /\ old' = FALSE
           /\ state' = IF CurrentReply THEN state ELSE "settled"
           /\ message' = IF CurrentReply THEN message ELSE "first"
           /\ UNCHANGED <<clicked,overlap>>
Reply == /\ state = "submitting" /\ state' = "settled" /\ message' = "second"
         /\ UNCHANGED <<old,clicked,overlap>>
Next == Retry \/ Click \/ Delayed \/ Reply
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ state \in {"error","submitting","settled"}
          /\ message \in {"first","none","second"}
          /\ old \in BOOLEAN /\ clicked \in BOOLEAN /\ overlap \in BOOLEAN
OneSubmission == ~overlap
CleanRetry == state = "submitting" => message = "none"
LatestReply == state = "settled" => message = "second"
Feedback == <>(state = "settled")
=============================================================================
