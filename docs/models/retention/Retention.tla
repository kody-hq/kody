------------------------------ MODULE Retention ------------------------------
(* retention.ts selects candidate rowids, then deletes a page at a time.
   A fresh row can inherit the old rowid. For a conversation or package
   a touch may refresh the original row, then an older touch can arrive. *)
EXTENDS Naturals
CONSTANTS RecheckCutoff, MonotoneTouch
VARIABLES stored, generation, cleaner, fresh, delayed
vars == <<stored, generation, cleaner, fresh, delayed>>
Init == /\ stored = 1 /\ generation = "original" /\ cleaner = "scan"
        /\ fresh = FALSE /\ delayed = TRUE
Scan == /\ cleaner = "scan" /\ stored < 2 /\ cleaner' = "selected"
        /\ UNCHANGED <<stored, generation, fresh, delayed>>
Refresh == /\ ~fresh /\ stored # 0 /\ fresh' = TRUE
           /\ generation' \in {"original","reused"} /\ stored' = 3
           /\ UNCHANGED <<cleaner, delayed>>
Touch == /\ delayed /\ generation = "original" /\ stored # 0
         /\ delayed' = FALSE
         /\ stored' = IF MonotoneTouch /\ stored > 1 THEN stored ELSE 1
         /\ UNCHANGED <<generation, cleaner, fresh>>
Delete == /\ cleaner = "selected" /\ cleaner' = "done"
          /\ stored' = IF ~RecheckCutoff \/ stored < 2 THEN 0 ELSE stored
          /\ UNCHANGED <<generation, fresh, delayed>>
Next == Scan \/ Refresh \/ Touch \/ Delete
Spec == Init /\ [][Next]_vars
TypeOK == /\ stored \in {0,1,3} /\ generation \in {"original","reused"}
          /\ cleaner \in {"scan","selected","done"}
          /\ fresh \in BOOLEAN /\ delayed \in BOOLEAN
KeepFresh == fresh => stored # 0
NoRegression == (fresh /\ stored # 0) => stored = 3
=============================================================================
