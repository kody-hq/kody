------------------------------ MODULE FailureNotice ------------------------------
(* The session stores queued_failures and parent_run_records before
   writing the parent's terminal error. An isolate can restart after the
   remote commit or after a subscriber accepts the event. The package
   invocation key includes the same parent run and package on replay. *)
EXTENDS Naturals
CONSTANTS ResumeDispatch, StableKey
VARIABLES pending, terminal, stage, notices, reset
vars == <<pending,terminal,stage,notices,reset>>
Init == /\ pending = TRUE /\ terminal = FALSE /\ stage = "write"
        /\ notices = 0 /\ reset = FALSE
Finish == /\ stage = "write" /\ terminal' = TRUE
          /\ stage' = IF ~terminal \/ ResumeDispatch THEN "publish" ELSE "clear"
          /\ UNCHANGED <<pending,notices,reset>>
Publish == /\ stage = "publish"
           /\ notices' = IF StableKey THEN 1 ELSE notices + 1
           /\ stage' = "clear" /\ UNCHANGED <<pending,terminal,reset>>
Reset == /\ ~reset /\ stage \in {"publish","clear"} /\ reset' = TRUE
         /\ stage' = "write" /\ UNCHANGED <<pending,terminal,notices>>
Clear == /\ stage = "clear" /\ pending' = FALSE /\ stage' = "done"
         /\ UNCHANGED <<terminal,notices,reset>>
Next == Finish \/ Publish \/ Reset \/ Clear
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ pending \in BOOLEAN /\ terminal \in BOOLEAN /\ reset \in BOOLEAN
          /\ notices \in 0..2 /\ stage \in {"write","publish","clear","done"}
BeforeClear == ~pending => notices > 0
SingleInvocation == notices <= 1
Settled == <>~pending
=============================================================================
