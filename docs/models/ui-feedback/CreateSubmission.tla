------------------------------ MODULE CreateSubmission ------------------------------
(* CreateOrganizationForm. Two submit events run before the observer's
   pending state reaches the form. A taken handle settles the mutation,
   and an edited draft may be confirmed next. *)
EXTENDS Naturals
CONSTANTS Synchronous, Release
VARIABLES submits, pending, gate, stage, retried
vars == <<submits,pending,gate,stage,retried>>
Init == /\ submits = 0 /\ pending = FALSE /\ gate = FALSE
        /\ stage = "first" /\ retried = FALSE
Confirm == /\ stage \in {"first","second"}
           /\ stage' = IF stage = "first" THEN "second" ELSE "wait"
           /\ submits' = IF pending \/ gate THEN submits ELSE submits + 1
           /\ gate' = Synchronous /\ UNCHANGED <<pending,retried>>
Render == /\ stage = "second" /\ ~pending /\ pending' = TRUE
          /\ UNCHANGED <<submits,gate,stage,retried>>
Taken == /\ stage = "wait" /\ stage' = "edit" /\ pending' = FALSE
         /\ gate' = (gate /\ ~Release) /\ UNCHANGED <<submits,retried>>
Retry == /\ stage = "edit" /\ stage' = "done"
         /\ retried' = (~pending /\ ~gate) /\ UNCHANGED <<pending,gate,submits>>
Next == Confirm \/ Render \/ Taken \/ Retry
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ submits \in 0..2 /\ pending \in BOOLEAN /\ gate \in BOOLEAN
          /\ stage \in {"first","second","wait","edit","done"} /\ retried \in BOOLEAN
Single == submits <= 1
CanRetry == stage = "done" => retried
Done == <>(stage = "done")
=============================================================================
