------------------------------ MODULE MenuRemount ------------------------------
(* A native take has dequeued a command for one machine. The panel
   can remount while IPC is in flight or before an effect consumes the
   result. The desktop provider survives. The registration may change. *)
CONSTANTS HoldClaim, CheckContext
VARIABLES remount, same, command
vars == <<remount,same,command>>
Init == /\ remount = FALSE /\ same = TRUE /\ command = "pending"
Remount == /\ ~remount /\ command \in {"pending","held"}
           /\ remount' = TRUE /\ same' \in BOOLEAN
           /\ command' = IF command = "held" /\ ~HoldClaim THEN "lost" ELSE command
Reply == /\ command = "pending"
         /\ command' = IF remount /\ ~HoldClaim THEN "lost" ELSE "held"
         /\ UNCHANGED <<remount,same>>
Consume == /\ command = "held"
           /\ command' = IF same \/ ~CheckContext THEN "sent" ELSE "discarded"
           /\ UNCHANGED <<remount,same>>
Next == Reply \/ Remount \/ Consume
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ remount \in BOOLEAN /\ same \in BOOLEAN
          /\ command \in {"pending","held","lost","sent","discarded"}
NoDrop == same => command \notin {"lost","discarded"}
SameMachine == command = "sent" => same
Settled == <>(command \in {"sent","discarded"})
=============================================================================
