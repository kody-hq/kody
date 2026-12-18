------------------------------ MODULE RepairLineage ------------------------------
(* workSourceTick. A rollback worker missed a forced-base request,
   wrote normal metadata and sent its first cursor PUT before its lease
   expired. That old PUT has no precondition. The new walker has observed
   no checkpoint. Check both ordinary resumption and manifest publication.
   Unmodified walks outside this repair still accept historical cursors. *)
CONSTANTS MarkRepair, SaveId, CheckResume, CheckPublish
VARIABLES phase, cursor, late, tagged, result
vars == <<phase,cursor,late,tagged,result>>
Init == /\ phase = "repair" /\ cursor = "absent"
        /\ late = TRUE /\ tagged = FALSE /\ result = "none"
LegacyWrite == /\ late /\ phase # "done"
               /\ cursor' \in {"old","old-ready"} /\ tagged' = FALSE
               /\ late' = FALSE /\ UNCHANGED <<phase,result>>
Repair == /\ phase = "repair" /\ phase' = "reserve"
          /\ UNCHANGED <<cursor,late,tagged,result>>
(* The replacement holder creates a fresh initial cursor, or loses
   the conditional write and sees the other cursor on its next tick. *)
Reserve == /\ phase = "reserve" /\ phase' = "read"
           /\ IF cursor = "absent"
                 THEN /\ cursor' = "new" /\ tagged' = (MarkRepair /\ SaveId)
                 ELSE UNCHANGED <<cursor,tagged>>
           /\ UNCHANGED <<late,result>>
Ready == /\ phase = "read" /\ cursor = "new" /\ cursor' = "new-ready"
         /\ UNCHANGED <<phase,late,tagged,result>>
Validate == /\ phase = "read" /\ phase' = "done"
            /\ LET ready == cursor \in {"old-ready","new-ready"}
                   check == IF ready THEN CheckPublish ELSE CheckResume
               IN result' = IF check /\ (tagged # MarkRepair) THEN "stop"
                            ELSE IF ready THEN "publish" ELSE "walk"
            /\ UNCHANGED <<cursor,late,tagged>>
Next == LegacyWrite \/ Repair \/ Reserve \/ Ready \/ Validate
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"repair","reserve","read","done"}
          /\ cursor \in {"absent","old","old-ready","new","new-ready"}
          /\ late \in BOOLEAN /\ tagged \in BOOLEAN
          /\ result \in {"none","stop","walk","publish"}
SameWalk == (phase = "done" /\ ~late) => result = "stop"
ValidResume == (phase = "done" /\ late) => result \in {"walk","publish"}
Decided == <>(phase = "done")
=============================================================================
