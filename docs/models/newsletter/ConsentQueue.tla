------------------------------ MODULE ConsentQueue ------------------------------
(* deliverMarketingConsentOutboxRow. A signup opt-in is followed by an
   opt-out. Outbox insertion may lag either consent write. Once the newer
   event succeeds the row is deleted. An older retry still has to compare
   with the saved choice, including when both times have the same precision.
   Already dispatched sends are left to subscriber ordering. *)
EXTENDS Naturals
CONSTANTS CompareSaved, BreakTieWithChoice, FilterCompetitors
VARIABLES optIn, optOut, sameTime, sequence, obsolete, notified
vars == <<optIn,optOut,sameTime,sequence,obsolete,notified>>
Init == /\ optIn = "writing" /\ optOut = "writing"
        /\ sameTime \in BOOLEAN /\ sequence = 0
        /\ obsolete = FALSE /\ notified = FALSE
WriteIn == /\ optIn = "writing" /\ optIn' = "queued"
           /\ sequence' = IF optOut = "writing" THEN 1 ELSE 2
           /\ UNCHANGED <<optOut,sameTime,obsolete,notified>>
WriteOut == /\ optOut = "writing" /\ optOut' = "queued"
            /\ UNCHANGED <<optIn,sameTime,sequence,obsolete,notified>>
EligibleIn == ~CompareSaved \/ (sameTime /\ ~BreakTieWithChoice)
RetryIn ==
    /\ optIn = "queued" /\ optIn' = "deleted"
    /\ obsolete' = (EligibleIn /\ (optOut # "queued" \/ (sameTime /\ sequence = 2)))
    /\ UNCHANGED <<optOut,sameTime,sequence,notified>>
SendOut ==
    /\ optOut = "queued" /\ optOut' = "deleted"
    /\ notified' = ~(sameTime /\ optIn = "queued" /\ sequence = 2 /\
                      (~FilterCompetitors \/ EligibleIn))
    /\ UNCHANGED <<optIn,sameTime,sequence,obsolete>>
Next == WriteIn \/ WriteOut \/ RetryIn \/ SendOut
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ optIn \in {"writing","queued","deleted"}
          /\ optOut \in {"writing","queued","deleted"}
          /\ sameTime \in BOOLEAN /\ sequence \in 0..2
          /\ obsolete \in BOOLEAN /\ notified \in BOOLEAN
NoStaleEvent == ~obsolete
Delivered == <>notified
=============================================================================
