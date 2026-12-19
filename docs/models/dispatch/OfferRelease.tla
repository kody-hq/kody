------------------------------ MODULE OfferRelease ------------------------------
(* Session #abortOffer, #retryAbort and dispatch. The old offer can already
   be gone (a redundant abort), or it can own the only daemon slot. A reset
   during signing loses the in-memory promise. A retry uses the same ID.
   For the new offer, the CLI can receive status and run.start before close
   while verification of the status frame is still pending. We model one
   fault at a time, either a reset or a rejected alarm request. *)
CONSTANTS DurableAbort, FlushFirst, DrainFrames, WakeBeforeSend, SendOnError
VARIABLES held, pending, lost, retry, frame, closing, active, failed
vars == <<held, pending, lost, retry, frame, closing, active, failed>>
Init == /\ held \in {"old","none"} /\ pending = TRUE /\ lost = FALSE
        /\ retry = "idle" /\ frame = "none" /\ closing = FALSE
        /\ active = TRUE /\ failed = FALSE
AlarmFails == /\ pending /\ active /\ ~failed /\ held = "old"
              /\ failed' = TRUE /\ active' = SendOnError
              /\ UNCHANGED <<held, pending, lost, retry, frame, closing>>
Reset == /\ pending /\ active /\ ~failed /\ UNCHANGED failed /\ active' = FALSE
         /\ pending' = DurableAbort /\ lost' = ~DurableAbort
         /\ UNCHANGED <<held, retry, frame, closing>>
Abort == /\ pending /\ (active \/ (WakeBeforeSend /\ ~failed)) /\ pending' = FALSE
         /\ held' = IF held = "started" THEN held ELSE "none"
         /\ UNCHANGED <<lost, retry, frame, closing, active, failed>>
Accept == /\ retry = "idle" /\ held = "none" /\ (~FlushFirst \/ ~pending)
          /\ held' = "new" /\ retry' = "accepted"
          /\ UNCHANGED <<pending, lost, frame, closing, active, failed>>
Commit == /\ retry = "accepted" /\ retry' = "committed" /\ frame' = "status"
          /\ UNCHANGED <<held, pending, lost, closing, active, failed>>
Close == /\ frame \in {"status","start"} /\ ~closing /\ closing' = TRUE
         /\ UNCHANGED <<held, pending, lost, retry, frame, active, failed>>
Verify == /\ frame \in {"status","start"}
          /\ frame' = IF frame = "status" /\ (~closing \/ DrainFrames)
                      THEN "start" ELSE "done"
          /\ held' = IF frame = "start" /\ held = "new" /\ (~closing \/ DrainFrames)
                     THEN "started" ELSE held
          /\ UNCHANGED <<pending, lost, retry, closing, active, failed>>
Next == AlarmFails \/ Reset \/ Abort \/ Accept \/ Commit \/ Close \/ Verify
Unfair == Init /\ [][Next]_vars
Spec == Unfair /\ WF_vars(Abort) /\ WF_vars(Verify)
TypeOK == /\ held \in {"old","none","new","started"}
          /\ pending \in BOOLEAN /\ lost \in BOOLEAN /\ closing \in BOOLEAN
          /\ active \in BOOLEAN /\ failed \in BOOLEAN
          /\ retry \in {"idle","accepted","committed"}
          /\ frame \in {"none","status","start","done"}
SlotRecoverable == held = "old" => (~lost /\ (active \/ (WakeBeforeSend /\ ~failed)))
OwnHold == retry # "idle" => held \in {"new","started"}
FinalFrame == frame = "done" => held = "started"
Drained == <>~pending /\ (retry = "committed" ~> frame = "done")
=============================================================================
