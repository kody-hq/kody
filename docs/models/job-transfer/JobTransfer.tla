------------------------------ MODULE JobTransfer ------------------------------
(* transferJobRowsOwner and rollbackJobRowOwner. An expired claim on a
   disabled job cannot be reclaimed through normal scheduling. An active
   holder can nonetheless renew between preflight and the ownership write.
   Model a single forward or rollback attempt after the worker stopped. *)
CONSTANTS AllowExpired, RecheckClaim
VARIABLES claim, pc, moved, disrupted
vars == <<claim, pc, moved, disrupted>>
Init == /\ claim \in {"expired","unknown","live","none"}
        /\ pc = "read" /\ moved = FALSE /\ disrupted = FALSE
Free == claim = "none" \/ (AllowExpired /\ claim = "expired")
Read == /\ pc = "read" /\ pc' = IF Free THEN "write" ELSE "done"
        /\ UNCHANGED <<claim, moved, disrupted>>
Renew == /\ pc = "write" /\ claim # "live" /\ claim' = "live"
         /\ UNCHANGED <<pc, moved, disrupted>>
Write == /\ pc = "write" /\ pc' = "done"
         /\ moved' = (~RecheckClaim \/ Free)
         /\ disrupted' = (moved' /\ claim \in {"unknown","live"})
         /\ claim' = IF moved' THEN "none" ELSE claim
Next == Read \/ Renew \/ Write
Spec == Init /\ [][Next]_vars
TypeOK == /\ claim \in {"expired","unknown","live","none"}
          /\ pc \in {"read","write","done"}
          /\ moved \in BOOLEAN /\ disrupted \in BOOLEAN
ExpiredReleased == (pc = "done" /\ claim = "expired") => moved
HolderUndisturbed == ~disrupted
=============================================================================
