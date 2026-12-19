------------------------------ MODULE HeldInvoice ------------------------------
(* rewardReferralForPaidInvoice and maybeRewardHeldReferralAfterEmailVerified.
   The last required address becomes verified once. An invoice callback
   either claims a verified referral or leaves a held row for that event.
   A and B stand for different invoice and paid-period pairs. *)
CONSTANTS HoldBeforeLookup, PreserveHeld
VARIABLES first, held, receipt, verified, stage, snapshot, canSendNext
vars == <<first,held,receipt,verified,stage,snapshot,canSendNext>>
Init == /\ first = "none" /\ held = "none" /\ receipt = "none"
        /\ verified = FALSE /\ stage = "start" /\ snapshot = FALSE
        /\ canSendNext \in BOOLEAN
Arrive == /\ stage = "start" /\ stage' = "check" /\ first' = "A"
          /\ held' = IF HoldBeforeLookup THEN "A" ELSE "none"
          /\ UNCHANGED <<receipt,verified,snapshot,canSendNext>>
Check == /\ stage = "check" /\ snapshot' = verified /\ stage' = "apply"
         /\ UNCHANGED <<first,held,receipt,verified,canSendNext>>
Finish == /\ stage = "apply" /\ stage' = "done"
          /\ receipt' = IF snapshot THEN first ELSE receipt
          /\ held' = IF receipt # "none" \/ snapshot THEN "none"
                     ELSE IF held = "none" THEN first ELSE held
          /\ UNCHANGED <<first,verified,snapshot,canSendNext>>
(* B may never arrive. Its read and claim use the held pair if one exists. *)
Later == /\ canSendNext /\ held # "none" /\ canSendNext' = FALSE
         /\ LET pair == IF PreserveHeld THEN held ELSE "B"
            IN /\ receipt' = IF verified THEN pair ELSE "none"
               /\ held' = IF verified THEN "none" ELSE pair
         /\ UNCHANGED <<first,verified,stage,snapshot>>
Verify == /\ ~verified /\ verified' = TRUE
          /\ receipt' = IF held = "none" THEN receipt ELSE held
          /\ held' = "none"
          /\ UNCHANGED <<first,stage,snapshot,canSendNext>>
Next == Arrive \/ Check \/ Finish \/ Later \/ Verify
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ first \in {"none","A"} /\ held \in {"none","A","B"}
          /\ receipt \in {"none","A","B"} /\ verified \in BOOLEAN
          /\ stage \in {"start","check","apply","done"}
          /\ snapshot \in BOOLEAN /\ canSendNext \in BOOLEAN
FirstPair == /\ held # "none" => held = first
             /\ receipt # "none" => receipt = first
Activated == <>(receipt # "none")
=============================================================================
