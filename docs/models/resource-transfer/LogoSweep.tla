------------------------------ MODULE LogoSweep ------------------------------
(* stageOrgTransferLogos and sweepOrgTransferLogos. A previous
   copy delays this one. The journal can expire before this writer
   begins. Once started, a PUT can outlive a timeout but finishes
   within the grace window. One delete can fail before R2 recovers.
   Without ReserveAtStart, all keys were reserved up front. *)
CONSTANTS Register, CompareSource, RetireWinner, GiveTime, KeepEntry, ReserveAtStart
VARIABLES phase, queued, writer, stored, marked, edited, failed, expired
vars == <<phase,queued,writer,stored,marked,edited,failed,expired>>
Terminal == {"committed","aborted"}
Init == /\ phase = "staging" /\ queued = TRUE /\ writer = FALSE /\ stored = FALSE
        /\ marked = (Register /\ ~ReserveAtStart) /\ edited \in BOOLEAN
        /\ failed = FALSE /\ expired = FALSE
Begin == /\ queued /\ queued' = FALSE
         /\ writer' = (phase = "staging" \/ ~ReserveAtStart)
         /\ marked' = (marked \/ (Register /\ ReserveAtStart /\ phase = "staging"))
         /\ UNCHANGED <<phase,stored,edited,failed,expired>>
Put == /\ writer /\ writer' = FALSE /\ stored' = TRUE
       /\ UNCHANGED <<phase,queued,marked,edited,failed,expired>>
Timeout == /\ phase = "staging" /\ phase' = "aborted" /\ stored' = FALSE
           /\ UNCHANGED <<queued,writer,marked,edited,failed,expired>>
Commit == LET ok == (~edited \/ ~CompareSource)
          IN /\ phase = "staging" /\ ~queued /\ ~writer
             /\ phase' = IF ok THEN "committed" ELSE "aborted"
             /\ marked' = (marked /\ ~(ok /\ RetireWinner))
             /\ UNCHANGED <<queued,writer,stored,edited,failed,expired>>
Grace == /\ phase \in Terminal /\ ~expired /\ (~GiveTime \/ ~writer)
         /\ expired' = TRUE
         /\ UNCHANGED <<phase,queued,writer,stored,marked,edited,failed>>
Try == /\ expired /\ marked /\ ~failed /\ failed' = TRUE /\ marked' = KeepEntry
       /\ UNCHANGED <<phase,queued,writer,stored,edited,expired>>
Sweep == /\ expired /\ marked /\ failed /\ marked' = FALSE /\ stored' = FALSE
         /\ UNCHANGED <<phase,queued,writer,edited,failed,expired>>
Next == Begin \/ Put \/ Timeout \/ Commit \/ Grace \/ Try \/ Sweep
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in (Terminal \cup {"staging"})
          /\ queued \in BOOLEAN /\ writer \in BOOLEAN /\ stored \in BOOLEAN
          /\ marked \in BOOLEAN /\ edited \in BOOLEAN
          /\ failed \in BOOLEAN /\ expired \in BOOLEAN
KeepEdit == phase = "committed" => ~edited
KeepLive == phase = "committed" => stored
Clean == <>(expired /\ ~queued /\ ~writer /\ ~marked /\ (phase = "committed" \/ ~stored))
=============================================================================
