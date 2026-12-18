------------------------------ MODULE MemoryAccess ------------------------------
(* A content edit read the previous timestamps. A newer acknowledgement
   can commit before either the content edit or a delayed acknowledgement.
   A deleted memory cannot gain new conversation suppression rows. *)
EXTENDS Naturals
CONSTANTS Monotone, EditOnlyContent, LiveSuppression
VARIABLES live, access, suppression, edit, acks, seen, afterDelete
vars == <<live,access,suppression,edit,acks,seen,afterDelete>>
Init == /\ live = TRUE /\ access = 0 /\ suppression = 0 /\ edit = TRUE
        /\ acks = {1,2} /\ seen = 0 /\ afterDelete = FALSE
Ack(t) == /\ t \in acks /\ acks' = acks \ {t}
          /\ access' = IF live /\ (~Monotone \/ t > access) THEN t ELSE access
          /\ suppression' = IF (live \/ ~LiveSuppression) /\ (~Monotone \/ t > suppression)
                            THEN t ELSE suppression
          /\ seen' = IF live /\ t > seen THEN t ELSE seen
          /\ afterDelete' = (afterDelete \/ (~live /\ suppression' # suppression))
          /\ UNCHANGED <<live,edit>>
Edit == /\ edit /\ live /\ edit' = FALSE
        /\ access' = IF EditOnlyContent THEN access ELSE 0
        /\ UNCHANGED <<live,suppression,acks,seen,afterDelete>>
Delete == /\ live /\ live' = FALSE
          /\ UNCHANGED <<access,suppression,edit,acks,seen,afterDelete>>
Next == Edit \/ Delete \/ \E t \in {1,2} : Ack(t)
Spec == Init /\ [][Next]_vars
TypeOK == /\ live \in BOOLEAN /\ edit \in BOOLEAN /\ acks \subseteq {1,2}
          /\ access \in 0..2 /\ seen \in 0..2 /\ suppression \in 0..2
          /\ afterDelete \in BOOLEAN
History == access = seen /\ (live => suppression = seen)
NoNewSuppression == ~afterDelete
=============================================================================
