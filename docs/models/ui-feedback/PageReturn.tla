------------------------------ MODULE PageReturn ------------------------------
(* oauth-consent-state.ts. The user returns via the browser cache.
   RESET releases the busy view. A delayed error from the previous
   page must not replace feedback from the current click. Model only
   rendered state and request IDs. The server outcome is external. *)
CONSTANTS Serialize, ClearBusy, MatchView
VARIABLES phase, returned, clicked, previous, overlap, outdated
vars == <<phase,returned,clicked,previous,overlap,outdated>>
Init == /\ phase = "signing_in" /\ returned = FALSE /\ clicked = FALSE
        /\ previous = TRUE /\ overlap = FALSE /\ outdated = FALSE
DoubleClick == /\ ~returned /\ ~clicked /\ clicked' = TRUE
               /\ overlap' = ~Serialize
               /\ UNCHANGED <<phase,returned,previous,outdated>>
Restore == /\ ~returned /\ returned' = TRUE
           /\ phase' = IF ClearBusy THEN "idle" ELSE phase
           /\ UNCHANGED <<clicked,previous,overlap,outdated>>
Start == /\ phase = "idle" /\ phase' = "deciding"
         /\ UNCHANGED <<returned,clicked,previous,overlap,outdated>>
Delayed == /\ returned /\ previous /\ previous' = FALSE
           /\ outdated' = (phase = "deciding" /\ ~MatchView)
           /\ phase' = IF outdated' THEN "error" ELSE phase
           /\ UNCHANGED <<returned,clicked,overlap>>
Reply == /\ phase = "deciding" /\ phase' \in {"error","redirecting"}
         /\ UNCHANGED <<returned,clicked,previous,overlap,outdated>>
Next == DoubleClick \/ Restore \/ Start \/ Delayed \/ Reply
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"signing_in","idle","deciding","error","redirecting"}
          /\ returned \in BOOLEAN /\ clicked \in BOOLEAN /\ previous \in BOOLEAN
          /\ overlap \in BOOLEAN /\ outdated \in BOOLEAN
Exclusive == ~overlap
CurrentFeedback == ~outdated
Reopened == <>(phase \in {"redirecting","error"})
=============================================================================
