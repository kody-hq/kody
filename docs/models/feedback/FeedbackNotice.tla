------------------------------ MODULE FeedbackNotice ------------------------------
(* sendPlatformFeedbackOutcomeEmail. Two separate resolutions of one report,
   each retried once. Claims are visible to later retries in this example.
   Concurrent KV reads and delivery after an ambiguous send are outside it. *)
EXTENDS Naturals
CONSTANTS IncludeCycle, CheckClaim
VARIABLES stage, keys, first, second
vars == <<stage,keys,first,second>>
Init == /\ stage = "first" /\ keys = {} /\ first = 0 /\ second = 0
Send ==
    /\ stage \in {"first","retry1","second","retry2"}
    /\ LET reopened == stage \in {"second","retry2"}
           key == IF reopened /\ IncludeCycle THEN "resolved:reopen:1" ELSE "resolved"
           send == ~CheckClaim \/ key \notin keys
       IN /\ keys' = keys \cup {key}
          /\ first' = IF send /\ ~reopened THEN first + 1 ELSE first
          /\ second' = IF send /\ reopened THEN second + 1 ELSE second
    /\ stage' = CASE stage = "first" -> "retry1"
                   [] stage = "retry1" -> "reopen"
                   [] stage = "second" -> "retry2"
                   [] OTHER -> "done"
ReopenAndResolve == /\ stage = "reopen" /\ stage' = "second"
                    /\ UNCHANGED <<keys,first,second>>
Next == Send \/ ReopenAndResolve
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"first","retry1","reopen","second","retry2","done"}
          /\ keys \subseteq {"resolved","resolved:reopen:1"}
          /\ first \in 0..2 /\ second \in 0..2
OnePerClosure == first <= 1 /\ second <= 1
BothClosures == stage = "done" => first = 1 /\ second = 1
Done == <>(stage = "done")
=============================================================================
