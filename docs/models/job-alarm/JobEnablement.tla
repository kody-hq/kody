------------------------------ MODULE JobEnablement ------------------------------
(* armJobForEnablement and armJobRowForEnablement. The requester read a
   disabled job. Other writes include a new schedule and an independent
   enable followed by a scheduler claim, even at the same timestamp. *)
CONSTANTS MatchInput, NarrowWrite, CheckClaim
VARIABLES enabled, claim, edit, stored, armed, user, done
vars == <<enabled, claim, edit, stored, armed, user, done>>
Init == /\ enabled = FALSE /\ claim = FALSE /\ edit = "none" /\ stored = "old"
        /\ armed = FALSE /\ user = "idle" /\ done = FALSE
Edit == /\ ~done /\ user = "idle" /\ user' = "changed"
        /\ edit' \in {"schedule","name"}
        /\ stored' = "new" /\ UNCHANGED <<enabled, claim, armed, done>>
CompetingEnable == /\ user = "idle" /\ ~done /\ user' = "on"
                   /\ enabled' = TRUE /\ UNCHANGED <<claim, edit, stored, armed, done>>
ClaimAndDisable == /\ user = "on" /\ ~done /\ user' = "off"
                   /\ enabled' = FALSE /\ claim' = TRUE
                   /\ UNCHANGED <<edit, stored, armed, done>>
Arm == /\ ~done /\ done' = TRUE
       /\ armed' = (~enabled /\ (~MatchInput \/ edit # "schedule") /\ (~CheckClaim \/ ~claim))
       /\ enabled' = (enabled \/ armed')
       /\ stored' = IF armed' /\ ~NarrowWrite THEN "old" ELSE stored
       /\ UNCHANGED <<claim, edit, user>>
Next == Edit \/ CompetingEnable \/ ClaimAndDisable \/ Arm
Spec == Init /\ [][Next]_vars
TypeOK == /\ enabled \in BOOLEAN /\ claim \in BOOLEAN /\ done \in BOOLEAN /\ armed \in BOOLEAN
          /\ user \in {"idle","on","off","changed"} /\ stored \in {"old","new"}
          /\ edit \in {"none","schedule","name"}
SameSchedule == edit = "schedule" => ~armed
EditKept == edit # "none" => stored = "new"
RunningLeftAlone == claim => ~armed
=============================================================================
