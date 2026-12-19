------------------------------ MODULE DrillVerdict ------------------------------
(* recordD1PacedRestoreDrillInterruption handles a second interruption.
   The marker identifies a table, or the source chain as a whole. The
   process can stop after its first write and lose a volatile verdict. *)
CONSTANTS SaveTogether
VARIABLES marker, verdict, pc
vars == <<marker, verdict, pc>>
Init == /\ marker \in {"chain","table"} /\ verdict = "absent" /\ pc = "detect"
Record == /\ pc = "detect" /\ marker # "none" /\ marker' = "none"
          /\ verdict' = IF SaveTogether THEN marker ELSE verdict
          /\ pc' = IF SaveTogether THEN "done" ELSE marker
Reset == /\ pc \in {"chain","table"} /\ pc' = "detect"
         /\ UNCHANGED <<marker, verdict>>
Write == /\ pc \in {"chain","table"} /\ verdict' = pc /\ pc' = "done"
         /\ UNCHANGED marker
Next == Record \/ Reset \/ Write
Spec == Init /\ [][Next]_vars
TypeOK == /\ marker \in {"chain","table","none"} /\ verdict \in {"chain","table","absent"}
          /\ pc \in {"detect","chain","table","done"}
RepeatRecorded == pc = "detect" => marker # "none" \/ verdict # "absent"
=============================================================================
