------------------------------ MODULE ArchitectureSwap ------------------------------
(* startUpdates on a translated Mac. electron-updater signals the
   download before the native updater signals staging. Another feed
   check may fail before restart. *)
CONSTANTS ProtectStaged
VARIABLES phase, record, channel
vars == <<phase,record,channel>>
Init == /\ phase = "downloaded" /\ record = "none" /\ channel = "native"
Stage == /\ phase = "downloaded" /\ phase' = "staged"
         /\ record' = "installing" /\ UNCHANGED channel
Error == /\ phase = "staged" /\ phase' = "ready"
         /\ record' = IF ProtectStaged THEN record ELSE "failed"
         /\ channel' = IF ProtectStaged THEN channel ELSE "original"
Next == Stage \/ Error
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"downloaded","staged","ready"}
          /\ record \in {"none","installing","failed"} /\ channel \in {"original","native"}
Ready == phase # "downloaded" => (record = "installing" /\ channel = "native")
Checked == <>(phase = "ready")
=============================================================================
