------------------------------ MODULE LegacyForce ------------------------------
(* A new tick recorded normal mode but crashed during schema discovery
   before writing any night metadata. The old operator route can now
   acknowledge a full base. On redeploy all sources must see that choice. *)
CONSTANTS ReadLegacy, PreserveDecision
VARIABLES stage, requested, mode, choice
vars == <<stage,requested,mode,choice>>
Init == /\ stage = "before" /\ mode = "normal" /\ requested = FALSE /\ choice = "none"
Rollback == /\ stage = "before" /\ stage' = "redeploy"
            /\ requested' \in BOOLEAN /\ UNCHANGED <<mode,choice>>
Resume == /\ stage = "redeploy" /\ stage' = "chosen"
          /\ choice' = IF requested /\ ReadLegacy THEN "base" ELSE mode
          /\ mode' = IF PreserveDecision THEN choice' ELSE mode
          /\ UNCHANGED requested
Next == Rollback \/ Resume
Spec == Init /\ [][Next]_vars
TypeOK == /\ stage \in {"before","redeploy","chosen"} /\ requested \in BOOLEAN
          /\ mode \in {"normal","base"} /\ choice \in {"none","normal","base"}
HonorRequest == (stage = "chosen" /\ requested) => choice = "base"
KeepMode == stage = "chosen" => choice = mode
=============================================================================
