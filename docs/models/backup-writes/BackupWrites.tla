------------------------------ MODULE BackupWrites ------------------------------
(* workSourceTick and guardDrBackupS3Writes. A sent a checkpoint at
   revision zero before its lease expired. B has already read zero. Its
   takeover must reserve that version before reading more rows. Include
   the interval after the reservation but before B's first checkpoint. *)
CONSTANTS ConditionalPut, ReserveCursor
VARIABLES delayed, cursor, next, stale
vars == <<delayed, cursor, next, stale>>
Init == /\ delayed = TRUE /\ cursor = "zero" /\ next = "observed" /\ stale = FALSE
Takeover == /\ next = "observed"
            /\ next' = IF cursor = "zero" THEN "working" ELSE "reread"
            /\ cursor' = IF ReserveCursor /\ cursor = "zero" THEN "reserved" ELSE cursor
            /\ UNCHANGED <<delayed, stale>>
Commit == /\ next = "working" /\ next' = "done" /\ cursor' = "new"
          /\ UNCHANGED <<delayed, stale>>
Deliver == /\ delayed /\ delayed' = FALSE
           /\ LET applies == ~ConditionalPut \/ cursor = "zero"
              IN /\ cursor' = IF applies THEN "old" ELSE cursor
                 /\ stale' = (applies /\ next \in {"working","done"})
           /\ UNCHANGED next
Next == Takeover \/ Commit \/ Deliver
Spec == Init /\ [][Next]_vars
TypeOK == /\ delayed \in BOOLEAN /\ stale \in BOOLEAN
          /\ cursor \in {"zero","reserved","old","new"}
          /\ next \in {"observed","working","done","reread"}
Fenced == ~stale
=============================================================================
