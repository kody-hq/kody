------------------------------ MODULE NightMode ------------------------------
(* choosePacedD1NightMode without a legacy request marker. The operator
   and first tick both read an absent mode. The create-only PUT chooses one
   daily mode for all sources, and the loser reads the winning decision. *)
CONSTANTS CreateOnly, ReadWinner
Actors == {"operator","tick"}
Wants(w) == IF w = "operator" THEN "base" ELSE "normal"
VARIABLES mode, seen
vars == <<mode, seen>>
Init == /\ mode = "unset" /\ seen = [w \in Actors |-> "unset"]
Put(w) == /\ seen[w] = "unset"
          /\ mode' = IF mode = "unset" \/ ~CreateOnly THEN Wants(w) ELSE mode
          /\ seen' = [seen EXCEPT ![w] = IF ReadWinner THEN mode' ELSE Wants(w)]
Next == \E w \in Actors : Put(w)
Spec == Init /\ [][Next]_vars
TypeOK == /\ mode \in {"unset","base","normal"} /\ seen \in [Actors -> {"unset","base","normal"}]
CommonChoice == \A w \in Actors : seen[w] = "unset" \/ seen[w] = mode
=============================================================================
