------------------------------ MODULE OtherSetting ------------------------------
(* deliverOneFollow has already read a publication. Follow writes advance
   an ordered revision even if the clock repeats. Only changing pushed
   delivery preserves the range of eligible publication snapshots. *)
EXTENDS Naturals
CONSTANTS Preserve, Reset, Tick
VARIABLES rev, since, edits, changed, sent, finished, enabled
vars == <<rev,since,edits,changed,sent,finished,enabled>>
Init == /\ rev = 0 /\ since = 0 /\ edits = 0 /\ changed = FALSE
        /\ sent = FALSE /\ finished = FALSE /\ enabled = TRUE
Edit == /\ ~finished /\ edits < 3 /\ edits' = edits + 1
        /\ enabled' \in BOOLEAN
        /\ changed' = (changed \/ ~enabled')
        /\ rev' = IF Tick THEN rev + 1 ELSE rev
        /\ since' = IF (enabled /\ enabled' /\ Preserve) \/ ~Reset THEN since ELSE rev'
        /\ UNCHANGED <<sent,finished>>
Deliver == /\ ~finished /\ finished' = TRUE
           /\ sent' = (enabled /\ since = 0)
           /\ UNCHANGED <<rev,since,edits,changed,enabled>>
Next == Edit \/ Deliver
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ rev \in 0..3 /\ since \in 0..rev /\ edits \in 0..3
          /\ changed \in BOOLEAN /\ sent \in BOOLEAN /\ finished \in BOOLEAN
          /\ enabled \in BOOLEAN
StillWanted == (finished /\ ~changed) => sent
NoResurrection == changed => ~sent
Done == <>finished
=============================================================================
