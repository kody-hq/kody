------------------------------ MODULE PublishSeal ------------------------------
(* finalizePublishedEntitySource, publishFromExternalRef and the admin
   handoff. A has a seal from an earlier visit. A later move back to A
   can lose its D1 response or fail before refreshing the projection. *)
EXTENDS Naturals
CONSTANTS MatchAttempt, SealLast
VARIABLES attempt, projection, sealA, phase
vars == <<attempt,projection,sealA,phase>>
Init == /\ attempt = 1 /\ projection = "A" /\ sealA = 1 /\ phase = "A"
PublishB == /\ phase = "A" /\ attempt' = 2 /\ projection' = "B"
            /\ phase' = "B" /\ UNCHANGED sealA
MoveBack == /\ phase = "B" /\ attempt' = 3 /\ phase' = "moved"
            /\ sealA' = IF SealLast THEN sealA ELSE 3
            /\ UNCHANGED projection
Refresh == /\ phase = "moved" /\ phase' = "refreshed" /\ projection' = "A"
           /\ UNCHANGED <<attempt,sealA>>
Seal == /\ phase = "refreshed" /\ sealA' = attempt /\ phase' = "sealed"
        /\ UNCHANGED <<attempt,projection>>
Retry == /\ phase \in {"moved","refreshed","sealed"}
         /\ phase' = IF ~MatchAttempt \/ sealA = attempt THEN "done" ELSE "repair"
         /\ UNCHANGED <<attempt,projection,sealA>>
Repair == /\ phase = "repair" /\ attempt' = 4 /\ projection' = "A"
          /\ sealA' = 4 /\ phase' = "done"
Next == PublishB \/ MoveBack \/ Refresh \/ Seal \/ Retry \/ Repair
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ attempt \in 1..4 /\ projection \in {"A","B"} /\ sealA \in {1,3,4}
          /\ phase \in {"A","B","moved","refreshed","sealed","repair","done"}
NoStaleProjection == phase = "done" => projection = "A"
Finished == <>(phase = "done")
=============================================================================
