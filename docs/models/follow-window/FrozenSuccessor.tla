------------------------------ MODULE FrozenSuccessor ------------------------------
(* mergeFollowPushWindow, settleFollowPushWindow and
   completeFollowPushPendingIfUnchanged. Commit A is being delivered.
   Arrivals B and C may land before the worker snapshots the successor,
   while it sends A, or after A is acknowledged. *)
EXTENDS Naturals
CONSTANTS Freeze, PromoteCurrent, AllowArrival
VARIABLES stage, current, buffer, read, accepted, delivered, next
vars == <<stage,current,buffer,read,accepted,delivered,next>>
Init == /\ stage = "claimed" /\ current = {"a"} /\ buffer = {}
        /\ read = {} /\ accepted = {"a"} /\ delivered = {} /\ next = 1
Read == /\ stage = "claimed" /\ stage' = "sent" /\ read' = buffer
        /\ UNCHANGED <<current,buffer,accepted,delivered,next>>
Push ==
    /\ next <= 2 /\ next' = next + 1
    /\ LET name == IF next = 1 THEN "b" ELSE "c"
           defer == stage # "complete" /\ Freeze
       IN /\ accepted' = accepted \cup {name}
          /\ current' = IF defer THEN current ELSE current \cup {name}
          /\ buffer' = IF defer THEN buffer \cup {name} ELSE buffer
    /\ UNCHANGED <<stage,read,delivered>>
Acknowledge ==
    /\ stage = "sent" /\ (AllowArrival \/ buffer = read)
    /\ delivered' = {"a"} /\ current' = IF PromoteCurrent THEN buffer ELSE read
    /\ stage' = "complete" /\ buffer' = {}
    /\ UNCHANGED <<read,accepted,next>>
Next == Read \/ Push \/ Acknowledge
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ stage \in {"claimed","sent","complete"} /\ next \in 1..3
          /\ current \subseteq {"a","b","c"} /\ buffer \subseteq {"b","c"}
          /\ read \subseteq {"b","c"} /\ accepted \subseteq {"a","b","c"}
          /\ delivered \subseteq {"a"}
Frozen == stage # "complete" => current = {"a"}
KeepArrivals == current \cup buffer \cup delivered = accepted
Progress == <>(stage = "complete")
=============================================================================
