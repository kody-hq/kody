------------------------------ MODULE MixedRollout ------------------------------
(* Migration 0476. A worker from before deployment can delete A after
   delivery, append to a frozen A, or replace A with C while B is buffered.
   An open A without a successor may also be replaced. Re-adopt its audience.
   Only persisted rows are modeled. The old worker already sent A. *)
CONSTANTS GuardDelete, GuardAppend, PreserveBuffer, ResetCapture
VARIABLES buffer, current, incoming, audience, act
vars == <<buffer,current,incoming,audience,act>>
Init == /\ buffer \in {"none","b"} /\ current = "a" /\ incoming = "none"
        /\ audience = "a" /\ act = "ready"
Remove == /\ act = "ready" /\ buffer = "b" /\ act' = "delete"
          /\ current' = IF GuardDelete THEN current ELSE "none"
          /\ buffer' = IF GuardDelete THEN buffer ELSE "none"
          /\ UNCHANGED <<incoming,audience>>
Append == /\ act = "ready" /\ buffer = "b" /\ act' = "append"
          /\ current' = IF GuardAppend THEN current ELSE "ac"
          /\ UNCHANGED <<incoming,buffer,audience>>
Replace ==
    /\ act = "ready" /\ act' = "roll" /\ incoming' = "c"
    /\ LET promote == buffer = "b" /\ PreserveBuffer
       IN /\ current' = IF promote THEN "b" ELSE "c"
          /\ buffer' = IF promote THEN "c" ELSE buffer
          /\ audience' = IF promote THEN "b" ELSE (IF ResetCapture THEN "adopt" ELSE audience)
Next == Remove \/ Append \/ Replace
Spec == Init /\ [][Next]_vars
TypeOK == /\ buffer \in {"none","b","c"} /\ current \in {"none","a","b","c","ac"}
          /\ incoming \in {"none","c"} /\ audience \in {"a","b","adopt"}
          /\ act \in {"ready","delete","append","roll"}
KeepBuffer == act = "delete" => buffer = "b"
Immutable == act = "append" => current = "a"
EarlierFirst == act = "roll" /\ buffer # "none" => current = "b" /\ buffer = incoming
OwnAudience == act = "roll" /\ buffer = "none" => audience = "adopt"
=============================================================================
