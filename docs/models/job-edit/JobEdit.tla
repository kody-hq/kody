------------------------------ MODULE JobEdit ------------------------------
(* jobUpdate and package republish prepare a job edit from an earlier
   snapshot. Separate a pause or scheduler write from updateJobRow, then
   let the caller decide whether to log the edit and set up the owner.
   Two timestamps may be equal. Model a rejection, not its later retry. *)
CONSTANTS CheckSettings, ProtectClaim, ProtectRetry, RequireChange
VARIABLES stage, other, enabled, claim, retry, applied, reported
vars == <<stage,other,enabled,claim,retry,applied,reported>>
Others == {"none","pause","claim","retry"}
Init == /\ stage = "read" /\ other = "none" /\ enabled = TRUE
        /\ claim = FALSE /\ retry = FALSE /\ applied = FALSE /\ reported = FALSE
Read == /\ stage = "read" /\ stage' = "write"
        /\ UNCHANGED <<other,enabled,claim,retry,applied,reported>>
Concurrent == /\ stage = "write" /\ other = "none"
              /\ other' \in Others \ {"none"}
              /\ enabled' = (other' # "pause")
              /\ claim' = (other' = "claim") /\ retry' = (other' = "retry")
              /\ UNCHANGED <<stage,applied,reported>>
Write == LET match == (~CheckSettings \/ enabled) /\ (~ProtectClaim \/ ~claim)
                      /\ (~ProtectRetry \/ ~retry)
         IN /\ stage = "write" /\ stage' = "audit" /\ applied' = match
            /\ enabled' = (enabled \/ match) /\ claim' = (claim /\ ~match)
            /\ retry' = (retry /\ ~match) /\ UNCHANGED <<other,reported>>
Audit == /\ stage = "audit" /\ stage' = "finished"
         /\ reported' = (applied \/ ~RequireChange)
         /\ UNCHANGED <<other,enabled,claim,retry,applied>>
Next == Read \/ Concurrent \/ Write \/ Audit
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"read","write","audit","finished"} /\ other \in Others
          /\ enabled \in BOOLEAN /\ claim \in BOOLEAN /\ retry \in BOOLEAN
          /\ applied \in BOOLEAN /\ reported \in BOOLEAN
PauseKept == other = "pause" => ~enabled
ClaimKept == other = "claim" => claim
RetryKept == other = "retry" => retry
AuditTrue == reported => applied
Done == <>(stage = "finished")
=============================================================================
