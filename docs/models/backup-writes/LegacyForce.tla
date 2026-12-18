------------------------------ MODULE LegacyForce ------------------------------
(* choosePacedD1NightMode. A legacy force request was sent before
   metadata existed. Its marker can arrive after a normal walk began.
   A delayed normal metadata PUT without any reservation is not a
   started walk. An old walker may already have started a forced base, or a
   delayed normal creation beat the new worker's create-only write. *)
CONSTANTS ReadLegacy, PreserveDecision, HonorStarted, ReconcileConflict, PinStarted, CheckStarted
VARIABLES source, mode, stage, choice, pending
vars == <<source,mode,stage,choice,pending>>
Init == /\ source \in {"none","metadata","normal","base"}
        /\ mode \in {"none","normal"}
        /\ pending = (source = "normal" /\ mode = "normal")
        /\ stage = "read" /\ choice = "none"
(* The legacy marker is now visible. The first configured source can
   have been written by a worker that never read the modern mode. *)
Read == /\ stage = "read" /\ stage' = "choose"
        /\ UNCHANGED <<mode,source,choice,pending>>
Race == /\ stage = "choose" /\ mode = "none"
        /\ stage' = "lost" /\ mode' = "normal"
        /\ UNCHANGED <<source,choice,pending>>
Choose == /\ stage \in {"choose","lost"}
          /\ choice' = IF stage = "lost" /\ ~ReconcileConflict THEN mode
                       ELSE IF source = "metadata" /\ ~CheckStarted THEN "normal"
                       ELSE IF source \in {"normal","base"} /\ HonorStarted THEN source
                       ELSE IF mode = "normal" /\ ~ReadLegacy THEN mode ELSE "base"
          /\ mode' = IF mode = "none" \/ PreserveDecision THEN choice' ELSE mode
          /\ pending' = (pending /\ ~PinStarted)
          /\ stage' = "done" /\ UNCHANGED source
(* A conditional upgrade issued when the first normal metadata was
   still in flight can arrive after the successor starts walking. Pinning
   the normal decision changes the ETag before the walk can resume. *)
LateUpgrade == /\ stage = "done" /\ pending /\ pending' = FALSE
               /\ mode' = "base" /\ UNCHANGED <<stage,source,choice>>
Next == Read \/ Race \/ Choose \/ LateUpgrade
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ pending \in BOOLEAN
          /\ stage \in {"read","choose","lost","done"}
          /\ source \in {"none","metadata","normal","base"} /\ mode \in {"normal","base","none"}
          /\ choice \in {"none","normal","base"}
HonorRequest == (stage = "done" /\ source # "normal") => choice = "base"
KeepMode == stage = "done" => choice = mode
NoSplit == (stage = "done" /\ source = "normal") => choice = source
Settled == <>(stage = "done")
=============================================================================
