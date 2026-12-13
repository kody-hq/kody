----------------------------- MODULE FilesTransfer -----------------------------
(* Begin and Stage map to org-transfer/files-apply.ts filesTransferApply
   review and stage. Fence and Release map to transferAcquireFence and
   transferReleaseFence in files/store.ts and files/room.ts. Commit maps to
   filesTransferApply.cutover in the D1 batch. Abort maps to clean and
   recoverExpiredTransfer. An expired attempt aborts before releasing writers. *)
EXTENDS Naturals

CONSTANTS Writers, LastVersion, LastAttempt, DrainWriters, CheckAttempt, AbortFirst
VARIABLES current, reviewed, staged, generation, evidence, status, fence, busy

vars == <<current, reviewed, staged, generation, evidence, status, fence, busy>>

Init == /\ current = 0 /\ reviewed = 0 /\ staged = 0
        /\ generation = 0 /\ evidence = 0 /\ status = "idle"
        /\ fence = FALSE /\ busy = {}

StartWrite(w) == /\ ~fence /\ status # "committed" /\ w \notin busy
                 /\ current < LastVersion
                 /\ busy' = busy \cup {w}
                 /\ UNCHANGED <<current, reviewed, staged, generation, evidence, status, fence>>

FinishWrite(w) == /\ w \in busy /\ current < LastVersion
                  /\ busy' = busy \ {w} /\ current' = current + 1
                  /\ UNCHANGED <<reviewed, staged, generation, evidence, status, fence>>

Begin == /\ status \in {"idle", "aborted"} /\ ~fence /\ generation < LastAttempt
         /\ status' = "preparing" /\ generation' = generation + 1
         /\ reviewed' = current
         /\ UNCHANGED <<current, staged, evidence, fence, busy>>

Fence == /\ status = "preparing" /\ ~fence
         /\ (~DrainWriters \/ busy = {})
         /\ fence' = TRUE
         /\ UNCHANGED <<current, reviewed, staged, generation, evidence, status, busy>>

Stage == /\ status = "preparing" /\ fence /\ current = reviewed
         /\ staged' = current /\ evidence' = generation
         /\ UNCHANGED <<current, reviewed, generation, status, fence, busy>>

Commit == /\ status = "preparing" /\ fence /\ evidence > 0
          /\ (~CheckAttempt \/ evidence = generation)
          /\ status' = "committed"
          /\ UNCHANGED <<current, reviewed, staged, generation, evidence, fence, busy>>

Abort == /\ status = "preparing"
         /\ status' = "aborted"
         /\ UNCHANGED <<current, reviewed, staged, generation, evidence, fence, busy>>

Release == /\ fence /\ (status = "aborted" \/ (status = "preparing" /\ ~AbortFirst))
           /\ fence' = FALSE
           /\ UNCHANGED <<current, reviewed, staged, generation, evidence, status, busy>>

Next == Begin \/ Fence \/ Stage \/ Commit \/ Abort \/ Release
        \/ \E w \in Writers : StartWrite(w) \/ FinishWrite(w)
Spec == Init /\ [][Next]_vars

TypeOK == /\ current \in 0..LastVersion /\ reviewed \in 0..LastVersion
          /\ staged \in 0..LastVersion /\ generation \in 0..LastAttempt
          /\ evidence \in 0..LastAttempt /\ busy \subseteq Writers
          /\ status \in {"idle", "preparing", "aborted", "committed"} /\ fence \in BOOLEAN

NoLostWrites == status = "committed" => staged = current
CommitMatchesAttempt == status = "committed" => evidence = generation
FenceSurvivesUntilDecision == (fence /\ status = "preparing") =>
                             (fence' \/ status' = "aborted")
NoEarlyRelease == [][FenceSurvivesUntilDecision]_vars
===============================================================================
