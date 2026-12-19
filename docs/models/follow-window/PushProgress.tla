------------------------------ MODULE PushProgress ------------------------------
(* deliverOneFollow and listFollowPushRecipients. Simulate a retry
   after persisting a per-follow outcome but before the window is retired.
   A successful invocation can have a failing sibling. No handler means
   a Recent entry, while 429 means a credit skip, never a Recent entry. *)
EXTENDS Naturals
CONSTANTS KeepHandled, KeepRecent, KeepSkip, PinName
VARIABLES decision, outcome, stage, calls, recent, skip, name, retried
vars == <<decision,outcome,stage,calls,recent,skip,name,retried>>
Init == /\ decision \in {"handled","recent","zero"}
        /\ outcome = "none" /\ calls = 0 /\ stage = "send"
        /\ recent = FALSE /\ skip = FALSE /\ name = "original" /\ retried = "none"
Send ==
    /\ stage = "send" /\ calls' = 1 /\ stage' = "wait"
    /\ outcome' = CASE decision = "handled" /\ KeepHandled -> "done"
                    [] decision = "recent" /\ KeepRecent -> "recent"
                    [] decision = "zero" /\ KeepSkip -> "zero"
                    [] OTHER -> "none"
    /\ UNCHANGED <<decision,recent,skip,name,retried>>
Rename == /\ stage = "wait" /\ name = "original" /\ name' = "new"
          /\ UNCHANGED <<decision,outcome,stage,calls,recent,skip,retried>>
Retry ==
    /\ stage = "wait" /\ stage' = "complete"
    /\ calls' = IF outcome = "none" THEN calls + 1 ELSE calls
    /\ retried' = IF outcome = "done" THEN "none" ELSE (IF PinName THEN "original" ELSE name)
    /\ recent' = (outcome = "recent") /\ skip' = (outcome = "zero")
    /\ UNCHANGED <<outcome,decision,name>>
Next == Send \/ Rename \/ Retry
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ decision \in {"handled","recent","zero"}
          /\ stage \in {"send","wait","complete"} /\ calls \in 0..2
          /\ outcome \in {"none","done","recent","zero"}
          /\ recent \in BOOLEAN /\ skip \in BOOLEAN
          /\ name \in {"original","new"} /\ retried \in {"none","original","new"}
NoSecondHandler == decision = "handled" => calls <= 1
KeepFallback == stage = "complete" /\ decision = "recent" => recent /\ calls = 1
RecordSkip == stage = "complete" /\ decision = "zero" => skip /\ ~recent /\ calls = 1
SameName == retried # "new"
Done == <>(stage = "complete")
=============================================================================
