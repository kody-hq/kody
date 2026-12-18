------------------------------ MODULE ProviderBuild ------------------------------
(* dispatchProvider may fail while uploading or after seal. Its cleanup
   differs from later verification, which can reject a committed build.
   The SQL guard must be a subset of the allowed REJECT transitions. *)
CONSTANTS AllowUploadReject, PreserveCommit
States == {"uploading","sealed","committed","rejected"}
VARIABLES build, cleanup, committed
vars == <<build,cleanup,committed>>
Init == /\ build = "uploading" /\ cleanup = "waiting" /\ committed = FALSE
Seal == /\ build = "uploading" /\ build' = "sealed" /\ UNCHANGED <<cleanup,committed>>
Commit == /\ build = "sealed" /\ committed' = TRUE /\ build' = "committed" /\ UNCHANGED cleanup
Fail == /\ cleanup = "waiting" /\ build \in {"uploading","sealed"}
        /\ cleanup' = "pending" /\ UNCHANGED <<build,committed>>
Reject == /\ cleanup = "pending"
          /\ IF build = "committed" /\ PreserveCommit
             THEN /\ cleanup' = "done" /\ UNCHANGED build
             ELSE /\ build' = "rejected"
                  /\ cleanup' = IF build = "uploading" /\ ~AllowUploadReject THEN "unmodeled" ELSE "done"
          /\ UNCHANGED committed
Next == Seal \/ Commit \/ Fail \/ Reject
Spec == Init /\ [][Next]_vars
TypeOK == /\ build \in States /\ committed \in BOOLEAN
          /\ cleanup \in {"waiting","pending","done","unmodeled"}
ValidReject == cleanup # "unmodeled"
CommittedSurvives == committed => build = "committed"
=============================================================================
