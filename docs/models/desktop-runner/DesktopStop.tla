------------------------------ MODULE DesktopStop ------------------------------
(* DesktopExecution.snapshot begins while local startup is enabled.
   An automatic start can be pending when Stop is requested. A slow
   poll which began before Stop must also respect the current settings. *)
CONSTANTS LiveSettings, WaitForStart
VARIABLES poll, enabled, runner, stopped
vars == <<poll,enabled,runner,stopped>>
Init == /\ poll = "reading" /\ enabled = TRUE /\ runner = "off" /\ stopped = FALSE
Observe == /\ poll = "reading"
           /\ poll' = IF enabled \/ ~LiveSettings THEN "starting" ELSE "done"
           /\ UNCHANGED <<enabled,runner,stopped>>
Start == /\ poll = "starting" /\ poll' = "done" /\ runner' = "on"
         /\ UNCHANGED <<enabled,stopped>>
Stop == /\ ~stopped /\ (~WaitForStart \/ poll # "starting")
        /\ enabled' = FALSE /\ runner' = "off" /\ stopped' = TRUE
        /\ UNCHANGED poll
Next == Observe \/ Start \/ Stop
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ poll \in {"reading","starting","done"} /\ runner \in {"on","off"}
          /\ enabled \in BOOLEAN /\ stopped \in BOOLEAN
StayStopped == stopped => runner = "off"
StopCompletes == <>stopped
=============================================================================
