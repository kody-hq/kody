------------------------------ MODULE InvocationPoll ------------------------------
(* idempotent-module-invocation.ts: a duplicate request A has observed
   a matching running claim. Its owner can release that claim, and B can
   reuse the key and stage a result before A's next poll. *)
CONSTANTS CheckEveryRead
VARIABLES claim, staged, caller, returned
vars == <<claim, staged, caller, returned>>
Init == /\ claim = "A" /\ staged = FALSE /\ caller = "poll"
        /\ returned = "none"
Release == /\ claim = "A" /\ ~staged /\ claim' = "none"
           /\ UNCHANGED <<staged, caller, returned>>
Reuse == /\ claim = "none" /\ claim' = "B"
         /\ UNCHANGED <<staged, caller, returned>>
Stage == /\ claim # "none" /\ ~staged /\ staged' = TRUE
         /\ UNCHANGED <<claim, caller, returned>>
Poll == /\ caller = "poll" /\ staged
        /\ IF CheckEveryRead /\ claim # "A"
            THEN /\ caller' = "mismatch" /\ UNCHANGED returned
            ELSE /\ caller' = "done" /\ returned' = claim
        /\ UNCHANGED <<claim, staged>>
Next == Release \/ Reuse \/ Stage \/ Poll
Spec == Init /\ [][Next]_vars
TypeOK == /\ claim \in {"A","B","none"} /\ staged \in BOOLEAN
          /\ caller \in {"poll","mismatch","done"}
          /\ returned \in {"none","A","B"}
OwnResult == returned # "B"
=============================================================================
