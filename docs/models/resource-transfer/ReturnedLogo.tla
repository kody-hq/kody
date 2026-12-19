------------------------------ MODULE ReturnedLogo ------------------------------
(* runOrgTransferPostCommit removes an old R2 source after cutover.
   Another row may still reference its key. A new upload has the same
   bytes. One competing upload can win after the read. A refit must
   compare its source, while an explicit replacement may displace
   the winner. Assume R2 writes and deletes return successfully. *)
CONSTANTS CheckReference, FreshKey, ReadDisplaced, DropRejected
VARIABLES phase, cleanup, live, seen, objects, discard, refit
vars == <<phase,cleanup,live,seen,objects,discard,refit>>
Keys == {"old","other","new"}
Key == IF FreshKey THEN "new" ELSE "old"
Init == /\ phase = "read" /\ cleanup = "check" /\ live \in {"none","old"}
        /\ seen = "none" /\ objects = {"old"} /\ discard = "none" /\ refit \in BOOLEAN
Check == /\ cleanup = "check"
         /\ cleanup' = IF CheckReference /\ live = "old" THEN "done" ELSE "delete"
         /\ UNCHANGED <<phase,live,seen,objects,discard,refit>>
Delete == /\ cleanup = "delete" /\ cleanup' = "done" /\ objects' = objects \ {"old"}
          /\ UNCHANGED <<phase,live,seen,discard,refit>>
Read == /\ phase = "read" /\ phase' = "upload" /\ seen' = live
        /\ UNCHANGED <<cleanup,live,objects,discard,refit>>
Other == /\ phase \in {"upload","save"} /\ live = "none" /\ live' = "other"
         /\ objects' = objects \cup {"other"}
         /\ UNCHANGED <<phase,cleanup,seen,discard,refit>>
Put == /\ phase = "upload" /\ phase' = "save" /\ objects' = objects \cup {Key}
       /\ UNCHANGED <<cleanup,live,seen,discard,refit>>
Save == LET accept == (~refit \/ live = seen)
            previous == IF ReadDisplaced THEN live ELSE seen
        IN /\ phase = "save" /\ phase' = "release"
           /\ live' = IF accept THEN Key ELSE live
           /\ discard' = IF accept THEN (IF previous # Key THEN previous ELSE "none")
                         ELSE (IF DropRejected THEN Key ELSE "none")
           /\ UNCHANGED <<cleanup,seen,objects,refit>>
Release == /\ phase = "release" /\ phase' = "done" /\ objects' = objects \ {discard}
           /\ UNCHANGED <<cleanup,live,seen,discard,refit>>
Next == Check \/ Delete \/ Read \/ Other \/ Put \/ Save \/ Release
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"read","upload","save","release","done"}
          /\ cleanup \in {"check","delete","done"} /\ live \in (Keys \cup {"none"})
          /\ seen \in (Keys \cup {"none"}) /\ discard \in (Keys \cup {"none"})
          /\ objects \subseteq Keys /\ refit \in BOOLEAN
Available == live = "none" \/ live \in objects
Finished == phase = "done" /\ cleanup = "done"
NoSpare == Finished => objects \subseteq {live}
Settles == <>Finished
=============================================================================
