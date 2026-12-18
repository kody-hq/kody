------------------------------ MODULE HostDrain ------------------------------
(* HostCommands.start/kill/runningBackground and daemon reconnectLoop.
   One free slot represents the last slot in the process budget. Admission
   reserves it until spawn, TERM changes status but does not release it,
   and a socket drop can follow acknowledgement of the originating run.
   Explicit shutdown and the update deadline are outside this soft drain. *)
CONSTANTS CountStarting, CountTerminating, HoldAcrossDrop
VARIABLES child, extra, link, draining, done
vars == <<child, extra, link, draining, done>>
Occupied == child \in {"starting","live","ending"}
Counted == (CountStarting /\ child = "starting") \/ child = "live"
           \/ (CountTerminating /\ child = "ending")
Init == /\ child = "starting" /\ extra = FALSE /\ link = "open"
        /\ draining = FALSE /\ done = FALSE
Spawn == /\ child = "starting" /\ child' = "live"
         /\ UNCHANGED <<extra, link, draining, done>>
Term == /\ child = "live" /\ child' = "ending"
        /\ UNCHANGED <<extra, link, draining, done>>
Exit == /\ child \in {"ending","live"} /\ child' = "exited"
        /\ UNCHANGED <<extra, link, draining, done>>
Admit == /\ ~draining /\ ~extra /\ ~Counted /\ extra' = TRUE
         /\ UNCHANGED <<child, link, draining, done>>
Drain == /\ ~draining /\ ~extra /\ child # "starting" /\ draining' = TRUE
         /\ UNCHANGED <<child, extra, link, done>>
Drop == /\ draining /\ ~done /\ link = "open" /\ link' = "offline"
        /\ UNCHANGED <<child, extra, draining, done>>
Stop == /\ draining /\ ~done
        /\ (~Counted \/ (link = "offline" /\ ~HoldAcrossDrop))
        /\ done' = TRUE /\ UNCHANGED <<child, extra, link, draining>>
Next == Spawn \/ Term \/ Exit \/ Admit \/ Drain \/ Drop \/ Stop
Spec == Init /\ [][Next]_vars /\ WF_vars(Exit) /\ WF_vars(Stop)
TypeOK == /\ child \in {"starting","live","ending","exited"}
          /\ extra \in BOOLEAN /\ link \in {"open","offline"}
          /\ draining \in BOOLEAN /\ done \in BOOLEAN
Capacity == ~extra \/ ~Occupied
WaitForExit == done => ~Occupied
EventuallyQuiet == draining ~> done
=============================================================================
