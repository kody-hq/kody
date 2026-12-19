------------------------------ MODULE AdoptWinner ------------------------------
(* commitMappingWrite rolls back an initial attempt after a concurrent
   default insert. It may adopt the live winner and retry once. A disable
   can occur while rebuilding the statement list or before the D1 batch.
   One winner and one sibling are enough to exercise the retry path. *)
CONSTANTS SavePlan, CheckWinner, SaveSibling
VARIABLES phase, off, observed, applied, recreated
vars == <<phase,off,observed,applied,recreated>>
Init == /\ phase = "retry" /\ off = {} /\ observed = {}
        /\ applied = FALSE /\ recreated = {}
Names == {"winner","sibling"}
Disable(t) == /\ phase # "done" /\ t \in Names \ off /\ off' = off \cup {t}
              /\ UNCHANGED <<phase,observed,applied,recreated>>
Retry == /\ phase = "retry" /\ phase' = "write"
         /\ observed' = off /\ UNCHANGED <<off,applied,recreated>>
Write == LET fresh == (~SavePlan /\ "winner" \in observed)
             sibling == (~SaveSibling /\ "sibling" \in observed)
             canWrite == (fresh \/ ~CheckWinner \/ "winner" \notin off)
                         /\ (sibling \/ "sibling" \notin off)
         IN /\ phase = "write" /\ phase' = "done"
            /\ applied' = canWrite
            /\ recreated' = IF canWrite THEN (IF fresh THEN {"winner"} ELSE {})
                               \cup (IF sibling THEN {"sibling"} ELSE {}) ELSE {}
            /\ UNCHANGED <<off,observed>>
Next == Retry \/ Write \/ (\E t \in Names: Disable(t))
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"retry","write","done"} /\ off \subseteq Names
          /\ observed \subseteq Names /\ applied \in BOOLEAN /\ recreated \subseteq Names
NeverRecreate == recreated = {}
CurrentWinner == (applied /\ recreated = {}) => "winner" \notin off
Done == <>(phase = "done")
=============================================================================
