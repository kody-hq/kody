------------------------------ MODULE LateAttachment ------------------------------
(* attachParentRunRecord. The parent started at t=0. While it waited
   offline a different occurrence succeeded at t=1. The queued child
   failed at t=2. The settlement row may be gone while the bounded
   queued_outcomes history still holds the failure. *)
EXTENDS Naturals
CONSTANTS SaveHistory, PreferHistory
VARIABLES staged, history, attached, finished, job
vars == <<staged,history,attached,finished,job>>
Init == /\ staged = TRUE /\ history = IF SaveHistory THEN 2 ELSE 0
        /\ attached = FALSE /\ finished = 0 /\ job = "success"
Settle == /\ staged /\ staged' = FALSE
          /\ UNCHANGED <<history,attached,finished,job>>
Attach == /\ ~attached /\ attached' = TRUE
          /\ finished' = IF staged THEN 2 ELSE IF PreferHistory THEN history ELSE 0
          /\ job' = IF finished' > 1 THEN "error" ELSE job
          /\ UNCHANGED <<history,staged>>
Next == Settle \/ Attach
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ staged \in BOOLEAN /\ attached \in BOOLEAN /\ history \in {0,2}
          /\ finished \in {0,2} /\ job \in {"success","error"}
OriginalTime == attached => (finished = 2 /\ job = "error")
Attached == <>attached
=============================================================================
