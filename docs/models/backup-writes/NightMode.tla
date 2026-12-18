------------------------------ MODULE NightMode ------------------------------
(* choosePacedD1NightMode. The operator and the first tick both read an
   absent mode before either PUT arrives. The legacy request was absent
   on this weekday. A successful response commits the choice for all
   sources, even if a competing request spent a full lease in flight. *)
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
