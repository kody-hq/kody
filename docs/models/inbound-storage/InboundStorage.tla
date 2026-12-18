-------------------------- MODULE InboundStorage --------------------------
(* email/system-inbound-delivery-store.ts: claimSystemInboundDeliveryStorage.
   Begin just after A's successful batch. The D1 read is a separate turn.
   B may reclaim after the storage timeout. A must never act with B's lease. *)
CONSTANT VerifyLease
VARIABLES lease, expired, result
vars == <<lease, expired, result>>
Init == /\ lease = "A" /\ expired = FALSE /\ result = "pending"
Expire == /\ ~expired /\ expired' = TRUE /\ UNCHANGED <<lease, result>>
Reclaim == /\ expired /\ lease = "A"
           /\ lease' = "B" /\ UNCHANGED <<expired, result>>
ReadBack == /\ result = "pending"
            /\ result' = IF VerifyLease /\ lease # "A" THEN "lost" ELSE lease
            /\ UNCHANGED <<lease, expired>>
Next == Expire \/ Reclaim \/ ReadBack
Spec == Init /\ [][Next]_vars
TypeOK == /\ lease \in {"A","B"} /\ expired \in BOOLEAN
          /\ result \in {"pending","lost","A","B"}
OwnLeaseOnly == result # "B"
==========================================================================
