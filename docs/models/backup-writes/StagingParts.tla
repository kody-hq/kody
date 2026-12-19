------------------------------ MODULE StagingParts ------------------------------
(* putStagingPart, readStagingTip and workSourceTick.completeTable.
   The base slot still has bytes X. A delayed writer wants Y. The new
   holder may reselect X or stage Y, and a manifest for an empty table
   may arrive separately. Treat each immutable version as a single part.
   A reset can occur between any two actions without losing these rows. *)
CONSTANTS Immutable, CheckpointMarker, MatchDigest
VARIABLES base, extra, selected, marker, step, delivered, result
vars == <<base, extra, selected, marker, step, delivered, result>>
Init == /\ base = "X" /\ extra = FALSE /\ selected \in {"X","Y"}
        /\ marker = FALSE /\ step = "prepare" /\ delivered = FALSE /\ result = "none"
LatePart == /\ ~delivered /\ delivered' = TRUE
            /\ base' = IF Immutable THEN base ELSE "Y"
            /\ extra' = (extra \/ Immutable)
            /\ UNCHANGED <<selected, marker, step, result>>
LateEmpty == /\ ~marker /\ marker' = TRUE
             /\ UNCHANGED <<base, extra, selected, step, delivered, result>>
Stage == /\ step = "prepare" /\ step' = "checkpoint"
         /\ base' = IF Immutable THEN base ELSE selected
         /\ extra' = (extra \/ (Immutable /\ selected = "Y"))
         /\ UNCHANGED <<selected, marker, delivered, result>>
Resume == /\ step = "checkpoint" /\ step' = "sealed"
          /\ result' = IF marker /\ ~CheckpointMarker THEN "empty"
                       ELSE IF MatchDigest /\ selected = "Y" /\ extra THEN "Y" ELSE base
          /\ UNCHANGED <<base, extra, selected, marker, delivered>>
Next == LatePart \/ LateEmpty \/ Stage \/ Resume
Spec == Init /\ [][Next]_vars /\ WF_vars(Stage) /\ WF_vars(Resume)
TypeOK == /\ base \in {"X","Y"} /\ selected \in {"X","Y"}
          /\ extra \in BOOLEAN /\ marker \in BOOLEAN /\ delivered \in BOOLEAN
          /\ step \in {"prepare","checkpoint","sealed"} /\ result \in {"none","empty","X","Y"}
KeepSelection == step = "sealed" => result = selected
Completes == <>(step = "sealed")
=============================================================================
