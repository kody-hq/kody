------------------------------ MODULE DeadLetter ------------------------------
(* adminDeadLetterQueueReplay has claimed a message. One concurrent
   ack or purge can run while a claim is fresh. Takeover combines expiry
   and a second claim. FinishOne models the original send failing;
   FinishTwo models the replacement send succeeding. *)
EXTENDS Naturals
CONSTANTS FenceAck, FilterPurge, MatchOwner
VARIABLES row, first, second, cleanup
vars == <<row, first, second, cleanup>>
Init == /\ row = "one" /\ first = "sending" /\ second = "idle"
        /\ cleanup = "pending"
Takeover == /\ first = "sending" /\ row = "one"
            /\ first' = "expired" /\ second' = "sending"
            /\ row' = "two" /\ UNCHANGED cleanup
Admin(op) == /\ cleanup = "pending" /\ cleanup' = op
             /\ row' = IF row = "parked" \/ (op = "ack" /\ ~FenceAck)
                            \/ (op = "purge" /\ ~FilterPurge)
                       THEN "gone" ELSE row
             /\ UNCHANGED <<first,second>>
FinishOne == /\ first \in {"sending","expired"}
             /\ first' = "failed"
             /\ row' = IF row = "one" \/ (~MatchOwner /\ row = "two")
                       THEN "parked" ELSE row
             /\ UNCHANGED <<second,cleanup>>
FinishTwo == /\ second = "sending" /\ second' = "delivered" /\ row' = "gone"
             /\ UNCHANGED <<first,cleanup>>
Next == Takeover \/ Admin("ack") \/ Admin("purge") \/ FinishOne \/ FinishTwo
Spec == Init /\ [][Next]_vars
TypeOK == /\ row \in {"one","two","parked","gone"}
          /\ first \in {"sending","expired","failed"}
          /\ second \in {"idle","sending","delivered"}
          /\ cleanup \in {"pending","ack","purge"}
KeepRetry == /\ (first = "sending" => row = "one")
             /\ (second = "sending" => row # "gone")
NewOwner == second = "sending" => row # "parked"
=============================================================================
