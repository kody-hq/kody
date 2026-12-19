------------------------------ MODULE CheckpointRetry ------------------------------
(* FileStore.write. A room recovers one revision and may encode a new
   Yjs checkpoint for the same text. The first provider PUT can still land
   before its grace period ends. A one-byte charge stands in for the original
   reservation. The quota counts only the surviving checkpoint after commit. *)
EXTENDS Naturals
CONSTANTS CompareDigest, WaitUnknown, CheckGrowth, ReplaceCharge
VARIABLES kind, budget, phase, pending, bytes, committed
vars == <<kind,budget,phase,pending,bytes,committed>>
Init == /\ kind \in {"same","rebuilt","legacy","larger"}
        /\ budget \in {1,2} /\ phase = "retry" /\ pending = TRUE
        /\ bytes = "absent" /\ committed = "none"
Needed == IF kind = "larger" THEN 2 ELSE 1
Encoding == IF kind = "same" THEN "first" ELSE "second"
OldPut == /\ pending /\ pending' = FALSE /\ bytes' = "first"
          /\ UNCHANGED <<kind,budget,phase,committed>>
MustWait == pending /\ (IF kind = "legacy" THEN WaitUnknown
                         ELSE CompareDigest /\ kind # "same")
OverQuota == Needed > 1 /\ CheckGrowth
             /\ Needed + (IF ReplaceCharge THEN 0 ELSE 1) > budget
Retry == /\ phase = "retry" /\ ~MustWait
         /\ phase' = IF OverQuota THEN "rejected" ELSE "done"
         /\ bytes' = IF OverQuota THEN bytes ELSE Encoding
         /\ committed' = IF OverQuota THEN "none" ELSE Encoding
         /\ UNCHANGED <<kind,budget,pending>>
Next == OldPut \/ Retry
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ kind \in {"same","rebuilt","legacy","larger"}
          /\ budget \in 1..2 /\ phase \in {"retry","rejected","done"}
          /\ pending \in BOOLEAN /\ bytes \in {"first","second","absent"}
          /\ committed \in {"first","second","none"}
ReadBack == phase = "done" => committed = bytes
WithinQuota == phase = "done" => Needed <= budget
AllowReplacement == phase = "rejected" => Needed > budget
Finished == <>(phase # "retry" /\ ~pending)
=============================================================================
