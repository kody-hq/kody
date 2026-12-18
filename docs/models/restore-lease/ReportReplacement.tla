------------------------------ MODULE ReportReplacement ------------------------------
(* writeDrillReport with an existing report. Before the conditional PUT
   one older replacement may land. A response may be lost after the PUT,
   followed by a transport retry using the old version. *)
CONSTANTS RetryConflict, ReadCommitted, CheckLease
VARIABLES object, observed, step, holder, result
vars == <<object,observed,step,holder,result>>
Init == /\ object = "interrupted" /\ observed = "interrupted"
        /\ step = "put" /\ holder = TRUE /\ result = "none"
Older == /\ step = "put" /\ object = "interrupted" /\ object' = "late"
         /\ UNCHANGED <<observed,step,holder,result>>
Put == /\ step = "put" /\ holder
       /\ object' = IF observed = object THEN "desired" ELSE object
       /\ step' \in IF observed = object THEN {"response","conflict"} ELSE {"conflict"}
       /\ UNCHANGED <<observed,holder,result>>
Read == /\ step = "conflict" /\ observed' = object
        /\ step' = IF object = "desired" THEN IF ReadCommitted THEN "response" ELSE "failed"
                   ELSE IF RetryConflict THEN "put" ELSE "failed"
        /\ UNCHANGED <<object,holder,result>>
Lose == /\ step = "conflict" /\ holder /\ holder' = FALSE
        /\ UNCHANGED <<observed,step,object,result>>
Finish == /\ step \in {"failed","response"}
          /\ result' = IF ~holder /\ CheckLease THEN "rejected"
                       ELSE IF step = "failed" THEN "missing" ELSE "attached"
          /\ step' = "done" /\ UNCHANGED <<object,observed,holder>>
Next == Older \/ Put \/ Read \/ Lose \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ object \in {"interrupted","late","desired"}
          /\ observed \in {"interrupted","late","desired"}
          /\ step \in {"put","response","conflict","failed","done"}
          /\ holder \in BOOLEAN /\ result \in {"none","missing","attached","rejected"}
Recorded == (step = "done" /\ holder) => (result = "attached" /\ object = "desired")
OwnerOnly == result = "attached" => holder
Terminates == <>(~holder \/ step = "done")
=============================================================================
