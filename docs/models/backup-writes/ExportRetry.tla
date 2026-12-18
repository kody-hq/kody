------------------------------ MODULE ExportRetry ------------------------------
(* d1-export-api.ts apiJson. One poll gets a 200 response with a
   disconnected body. The second and final attempt returns valid JSON.
   Parsing a complete malformed document stays terminal. *)
EXTENDS Naturals
CONSTANTS RetryRead
VARIABLES attempt, phase, first
vars == <<attempt,phase,first>>
Init == /\ attempt = 1 /\ phase = "fetch" /\ first \in {"disconnect","malformed"}
Headers == /\ phase = "fetch" /\ phase' = "read" /\ UNCHANGED <<attempt,first>>
Read == /\ phase = "read"
        /\ IF attempt = 1 /\ first = "disconnect" /\ RetryRead
           THEN /\ phase' = "fetch" /\ attempt' = 2
           ELSE /\ phase' = IF attempt = 2 THEN "ready" ELSE "failed"
                /\ UNCHANGED attempt
        /\ UNCHANGED first
Next == Headers \/ Read
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ attempt \in 1..2 /\ phase \in {"fetch","read","ready","failed"}
          /\ first \in {"disconnect","malformed"}
RetryTransient == phase = "failed" => first = "malformed"
RejectMalformed == first = "malformed" => attempt = 1
Terminated == <>(phase \in {"failed","ready"})
=============================================================================
