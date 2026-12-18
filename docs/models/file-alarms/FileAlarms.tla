------------------------------ MODULE FileAlarms ------------------------------
(* FileStore.remove, CommentLedger, FileRoom.alarm. Model a page size of
   one and two notifications. A reset after marking a purge can skip the
   immediate purge RPC. Delivery can finish one page then go idle. *)
EXTENDS Naturals
CONSTANTS ArmWithMarker, RearmPage
VARIABLES purge, purgeAlarm, outbox, roomAlarm
vars == <<purge, purgeAlarm, outbox, roomAlarm>>
Init == /\ purge = "live" /\ purgeAlarm = FALSE
        /\ outbox = 2 /\ roomAlarm = TRUE
Remove == /\ purge = "live" /\ purge' = "pending"
          /\ purgeAlarm' = ArmWithMarker /\ UNCHANGED <<outbox, roomAlarm>>
PurgeRPC == /\ purge = "pending" /\ purgeAlarm /\ purge' = "purged"
            /\ purgeAlarm' = FALSE /\ UNCHANGED <<outbox, roomAlarm>>
Page == /\ roomAlarm /\ outbox > 0 /\ outbox' = outbox - 1
        /\ roomAlarm' = (RearmPage /\ outbox > 1)
        /\ UNCHANGED <<purge, purgeAlarm>>
Next == Remove \/ PurgeRPC \/ Page
Spec == Init /\ [][Next]_vars /\ WF_vars(Page) /\ WF_vars(PurgeRPC)
TypeOK == /\ purge \in {"live","pending","purged"} /\ outbox \in 0..2
          /\ purgeAlarm \in BOOLEAN /\ roomAlarm \in BOOLEAN
IdlePurgeWakes == purge = "pending" => purgeAlarm
IdleRoomWakes == outbox > 0 => roomAlarm
Drained == /\ <>(outbox = 0) /\ (purge = "pending" ~> purge = "purged")
=============================================================================
