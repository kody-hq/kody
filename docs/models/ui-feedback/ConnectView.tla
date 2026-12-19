------------------------------ MODULE ConnectView ------------------------------
(* connect-oauth-state.ts defines separate step and operation actors.
   Interleave a save receipt and navigation with the current operation.
   Two clicks can overlap. An old SETTLED event can arrive before the
   current operation settles. Model the page and busy indicator only. *)
CONSTANTS CheckStep, MatchOperation, BlockRepeat, KeepReceipt
VARIABLES step, entered, busy, clicked, overlap, waiting, old, saved
vars == <<step,entered,busy,clicked,overlap,waiting,old,saved>>
Init == /\ step = "setup" /\ entered = FALSE /\ busy = TRUE /\ clicked = FALSE
        /\ overlap = FALSE /\ waiting = TRUE /\ old = TRUE /\ saved = FALSE
NextView == /\ step = "setup" /\ step' = "connect"
            /\ UNCHANGED <<entered,busy,clicked,overlap,waiting,old,saved>>
Choose == /\ step = "connect" /\ step' \in {"callback","device"} /\ entered' = TRUE
          /\ UNCHANGED <<busy,clicked,overlap,waiting,old,saved>>
Receipt == /\ step # "success" /\ (step \in {"callback","device"} \/ ~CheckStep)
           /\ step' = "success" /\ saved' = TRUE
           /\ UNCHANGED <<entered,busy,clicked,overlap,waiting,old>>
DelayedView == /\ step = "success" /\ ~KeepReceipt /\ step' = "connect"
               /\ UNCHANGED <<entered,busy,clicked,overlap,waiting,old,saved>>
Click == /\ busy /\ ~clicked /\ clicked' = TRUE /\ overlap' = ~BlockRepeat
         /\ UNCHANGED <<step,entered,busy,waiting,old,saved>>
OldFinish == /\ old /\ old' = FALSE /\ busy' = (busy /\ MatchOperation)
             /\ UNCHANGED <<step,entered,clicked,overlap,waiting,saved>>
Finish == /\ waiting /\ waiting' = FALSE /\ busy' = FALSE
          /\ UNCHANGED <<step,entered,clicked,overlap,old,saved>>
Next == NextView \/ Choose \/ Receipt \/ DelayedView \/ Click \/ OldFinish \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Finish)
TypeOK == /\ step \in {"setup","connect","callback","device","success"}
          /\ entered \in BOOLEAN /\ busy \in BOOLEAN /\ clicked \in BOOLEAN
          /\ overlap \in BOOLEAN /\ waiting \in BOOLEAN /\ old \in BOOLEAN /\ saved \in BOOLEAN
AfterEntry == saved => entered
ReceiptStays == saved => step = "success"
OneClick == ~overlap
InProgress == busy = waiting
Settled == <>(~busy)
=============================================================================
