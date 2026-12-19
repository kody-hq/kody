------------------------------ MODULE RewardBatch ------------------------------
(* rewardReferralForPaidInvoice and stackReferralCreditsStatement. Two
   deliveries have passed preflight. A matching one may be an interrupted
   reward retry. The final owner and org reads are inside the D1 batch.
   A failed batch leaves the original state, so it is a stuttering step. *)
EXTENDS Naturals
CONSTANTS ClaimOnce, SameInvoice, StillLive, CreditInBatch
VARIABLES missing, grant, left, right, period, attempts, grantWhen
vars == <<missing,grant,left,right,period,attempts,grantWhen>>
Init == /\ missing = "none" /\ grant = FALSE
        /\ left = 0 /\ right = 0 /\ period = "none" /\ grantWhen = "none"
        /\ attempts \in {{"a1","a2"},{"a1","b"}}
LoseParty == /\ missing = "none" /\ missing' \in {"org","owner"}
             /\ UNCHANGED <<grant,left,right,period,attempts,grantWhen>>
Apply(i) ==
    /\ i \in attempts /\ attempts' = attempts \ {i}
    /\ LET won == (~ClaimOnce \/ ~grant) /\ (~SameInvoice \/ i # "b")
                  /\ (~StillLive \/ missing = "none")
       IN /\ grant' = (grant \/ won)
          /\ grantWhen' = IF won THEN missing ELSE grantWhen
          /\ period' = IF won THEN (IF i = "b" THEN "B" ELSE "A") ELSE period
          /\ left' = IF won /\ CreditInBatch THEN left + 1 ELSE left
          /\ right' = IF won /\ CreditInBatch /\ missing # "org" THEN right + 1 ELSE right
    /\ UNCHANGED missing
Next == LoseParty \/ (\E i \in attempts : Apply(i))
Spec == Init /\ [][Next]_vars
TypeOK == /\ missing \in {"none","org","owner"} /\ grant \in BOOLEAN
          /\ left \in 0..2 /\ right \in 0..2 /\ period \in {"none","A","B"}
          /\ attempts \subseteq {"a1","a2","b"} /\ grantWhen \in {"none","org","owner"}
OneReward == left <= 1 /\ right <= 1
MatchingInvoice == period # "B"
EligibleAtGrant == grantWhen = "none"
BothOrNeither == (grant /\ grantWhen = "none") => left = right /\ left > 0
=============================================================================
