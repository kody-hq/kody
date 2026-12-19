------------------------------ MODULE RegistrationFeedback ------------------------------
(* DesktopMachinePanel.daemon. A log is already visible when refresh
   starts. Forget may detach the machine and reattach the same IDs
   before the response arrives. Waiting for the daemon keeps the lock
   even when the panel no longer accepts the pending response. *)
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
