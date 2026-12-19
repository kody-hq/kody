------------------------------ MODULE RegistrationFeedback ------------------------------
(* DesktopMachinePanel.daemon. Refresh starts with a log visible.
   Forgetting the machine can clear its feedback before it reattaches
   with the same IDs. Only the pending request can publish its response;
   the command lock lasts through the action and status refresh. *)
CONSTANTS ResetFeedback, RetireRequest, PreserveLock, ShowCurrent
VARIABLES view, output, waiting, locked
vars == <<view,output,waiting,locked>>
Views == {"original","forgotten","reattached"}
Init == /\ view = "original" /\ output = "log"
        /\ waiting = TRUE /\ locked = TRUE
Change == /\ view # "reattached"
          /\ view' = IF view = "original" THEN "forgotten" ELSE "reattached"
          /\ output' = IF ResetFeedback THEN "none" ELSE output
          /\ locked' = (locked /\ PreserveLock)
          /\ UNCHANGED waiting
Finish == /\ waiting /\ waiting' = FALSE /\ locked' = FALSE
          /\ output' = IF ShowCurrent /\ (view = "original" \/
                        (~RetireRequest /\ view = "reattached"))
                       THEN "reply" ELSE output
          /\ UNCHANGED view
Next == Change \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Finish)
TypeOK == /\ view \in Views /\ output \in {"log","none","reply"}
          /\ waiting \in BOOLEAN /\ locked \in BOOLEAN
Fresh == view # "original" => output = "none"
Current == (view = "original" /\ ~waiting) => output = "reply"
SingleCommand == waiting = locked
Settled == <>(~locked)
=============================================================================
