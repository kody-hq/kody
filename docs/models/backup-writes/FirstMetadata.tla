------------------------------ MODULE FirstMetadata ------------------------------
(* loadOrCreateNightMeta after choosePacedD1NightMode upgrades an
   unstarted night. A normal initial PUT left the previous holder before
   its lease expired. That holder cannot reserve a walk cursor anymore.
   A losing conditional create fails the tick. A later walk of that
   source reads the winner and may repair it if no cursor exists. *)
CONSTANTS CreateOnly, RepairInitial
VARIABLES metadata, pending, step, observed
vars == <<metadata,pending,step,observed>>
Init == /\ metadata = "absent" /\ pending = TRUE
        /\ step = "read" /\ observed = "absent"
Late == /\ pending /\ pending' = FALSE
        /\ metadata' = IF CreateOnly /\ metadata # "absent" THEN metadata ELSE "normal"
        /\ UNCHANGED <<step,observed>>
Read == /\ step = "read" /\ observed' = metadata
        /\ step' = "write" /\ UNCHANGED <<pending,metadata>>
Save == /\ step = "write"
        /\ IF metadata # observed
              THEN /\ step' = "read" /\ UNCHANGED metadata
              ELSE /\ step' = "started"
                   /\ metadata' = IF observed = "normal" /\ ~RepairInitial
                                    THEN observed ELSE "base"
        /\ UNCHANGED <<pending,observed>>
Next == Late \/ Read \/ Save
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ metadata \in {"normal","absent","base"} /\ pending \in BOOLEAN
          /\ step \in {"read","write","started"} /\ observed \in {"normal","absent","base"}
ModeMatches == step = "started" => metadata = "base"
WalkStarts == <>(step = "started")
=============================================================================
