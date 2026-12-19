------------------------------ MODULE RunnerAction ------------------------------
(* DesktopExecution.startRunner, stopRunner, restartRunner. A newer status poll
   can complete before the command acts. Choose the most recently started probe
   that has completed for this registration. A local restart probes again
   after stopping. *)
CONSTANTS ReadCurrent, CheckRegistration, RecheckRestart, RefreshAfterStop
VARIABLES action, registration, stage, installed, effect, owner, mode
vars == <<action,registration,stage,installed,effect,owner,mode>>
Init == /\ action \in {"start","stop","restart"}
        /\ registration = "A" /\ stage = "probe" /\ installed = FALSE
        /\ effect = "none" /\ owner = "none" /\ mode = "none"
NewerPoll == /\ stage \in {"probe","stopped"} /\ ~installed /\ registration = "A"
             /\ installed' = TRUE
             /\ UNCHANGED <<action,registration,stage,effect,owner,mode>>
Replace == /\ registration = "A" /\ registration' = "B"
           /\ UNCHANGED <<action,stage,installed,effect,owner,mode>>
Act == /\ stage = "probe"
       /\ UNCHANGED <<action,registration,installed>>
       /\ LET current == registration = "A" \/ ~CheckRegistration
              known == IF installed /\ ReadCurrent THEN "service" ELSE "local"
          IN /\ mode' = IF installed THEN "service" ELSE "local"
             /\ owner' = IF current THEN registration ELSE "none"
             /\ effect' = IF current THEN known ELSE "none"
             /\ stage' = IF current /\ action = "restart" /\ known = "local"
                         THEN "stopped" ELSE "done"
Restart == /\ stage = "stopped" /\ stage' = "done"
           /\ owner' = IF RecheckRestart /\ registration # "A" THEN "none" ELSE registration
           /\ mode' = IF installed THEN "service" ELSE "local"
           /\ effect' = IF (RecheckRestart /\ registration # "A") \/ (installed /\ RefreshAfterStop)
                        THEN "none" ELSE "local"
           /\ UNCHANGED <<registration,action,installed>>
Next == NewerPoll \/ Replace \/ Act \/ Restart
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ action \in {"start","stop","restart"} /\ installed \in BOOLEAN
          /\ registration \in {"A","B"} /\ owner \in {"A","B","none"}
          /\ stage \in {"probe","stopped","done"}
          /\ effect \in {"none","local","service"} /\ mode \in {"none","local","service"}
RightMode == effect # "none" => effect = mode
RightRegistration == owner # "B"
Done == <>(stage = "done")
=============================================================================
