------------------------------ MODULE DeviceReply ------------------------------
(* connect-oauth-device-state.ts and ui-actor.node.test.ts. The
   countdown expires locally before a pending poll returns. A final
   success for that view may replace the error, even after a timer
   tick. Reset can instead open a second view. We model display
   only, with the server answer supplied as an input. *)
CONSTANTS RetainOnTick, AcceptLate, MatchView
VARIABLES view, state, ticked, tracking, response, stale
vars == <<view,state,ticked,tracking,response,stale>>
Init == /\ view = "first" /\ state = "polling" /\ ticked = FALSE
        /\ tracking = TRUE /\ response = "waiting" /\ stale = FALSE
Tick == /\ state = "polling" /\ ~ticked /\ view = "first"
        /\ ticked' = TRUE /\ tracking' = RetainOnTick
        /\ UNCHANGED <<view,state,response,stale>>
Expire == /\ state = "polling" /\ view = "first" /\ state' = "error"
          /\ UNCHANGED <<view,ticked,tracking,response,stale>>
Reset == /\ state = "error" /\ response = "waiting" /\ view' = "second"
         /\ state' = "polling" /\ tracking' = FALSE
         /\ UNCHANGED <<ticked,response,stale>>
Reply == LET current == (view = "first" /\ tracking)
             show == (current /\ (state = "polling" \/ AcceptLate))
                     \/ (~MatchView /\ view = "second")
         IN /\ response = "waiting" /\ response' = "done"
            /\ stale' = (show /\ view = "second")
            /\ state' = IF show THEN "success" ELSE state
            /\ UNCHANGED <<view,ticked,tracking>>
Next == Tick \/ Expire \/ Reset \/ Reply
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ view \in {"first","second"} /\ state \in {"polling","error","success"}
          /\ ticked \in BOOLEAN /\ tracking \in BOOLEAN /\ stale \in BOOLEAN
          /\ response \in {"waiting","done"}
SameView == (view = "first" /\ response = "done") => state = "success"
CleanRestart == ~stale
Responds == <>(response = "done")
=============================================================================
