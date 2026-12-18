------------------------------ MODULE AvatarSwap ------------------------------
(* swapAvatarKey: e.g. the user switches from A to B then uploads A again
   before B's cleanup completes. Include both uploads, D1 swaps and R2
   cleanup as separate operations. Readers address the public content hash
   but each upload must have a private, never-reused object key. *)
CONSTANTS UniqueKey, ReadAtSwap
Writers == {"reupload","replace"}
Keys == {"original","newA","B"}
Key(w) == IF w = "replace" THEN "B" ELSE IF UniqueKey THEN "newA" ELSE "original"
VARIABLES existing, pointer, pc, previous
vars == <<existing, pointer, pc, previous>>
Init == /\ existing = {"original"} /\ pointer = "original"
        /\ pc = [w \in Writers |-> "put"]
        /\ previous = [w \in Writers |-> "original"]
Put(w) == /\ pc[w] = "put" /\ existing' = existing \cup {Key(w)}
          /\ pc' = [pc EXCEPT ![w] = "swap"] /\ UNCHANGED <<pointer, previous>>
Swap(w) == /\ pc[w] = "swap" /\ pointer' = Key(w)
           /\ previous' = [previous EXCEPT ![w] = IF ReadAtSwap THEN pointer ELSE @]
           /\ pc' = [pc EXCEPT ![w] = "clean"] /\ UNCHANGED existing
Clean(w) == /\ pc[w] = "clean"
            /\ existing' = IF previous[w] = Key(w) THEN existing
                            ELSE existing \ {previous[w]}
            /\ pc' = [pc EXCEPT ![w] = "done"] /\ UNCHANGED <<pointer, previous>>
Next == \E w \in Writers : Put(w) \/ Swap(w) \/ Clean(w)
Spec == Init /\ [][Next]_vars
TypeOK == /\ existing \subseteq Keys /\ pointer \in Keys
          /\ pc \in [Writers -> {"put","swap","clean","done"}]
          /\ previous \in [Writers -> Keys]
VisibleAvatar == pointer \in existing
NoAbandonedUpload == (\A w \in Writers : pc[w] = "done") => existing \subseteq {pointer}
=============================================================================
