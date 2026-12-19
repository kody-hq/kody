------------------------------ MODULE CompletionReport ------------------------------
(* HostCommands.setReporter flushes the backlog after hello. The previous
   reporter can reject after that flush, with no later reconnect. Assume
   room in the bounded queue and successful delivery by the new reporter. *)
CONSTANTS RetryNewReporter
VARIABLES link, result
vars == <<link, result>>
Init == /\ link = "old" /\ result = "sending"
Drop == /\ link = "old" /\ link' = "offline" /\ UNCHANGED result
Reconnect == /\ link = "offline" /\ link' = "new"
             /\ result' = IF result = "queued" THEN "delivered" ELSE result
LateRejection == /\ result = "sending" /\ link # "old" /\ UNCHANGED link
                 /\ result' = IF RetryNewReporter /\ link = "new" THEN "delivered" ELSE "queued"
Next == Drop \/ Reconnect \/ LateRejection
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ link \in {"old","offline","new"}
          /\ result \in {"sending","queued","delivered"}
NoStrandedResult == link = "new" => result # "queued"
Delivered == <>(result = "delivered")
=============================================================================
