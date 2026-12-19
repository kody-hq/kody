------------------------------ MODULE WindowWrite ------------------------------
(* upsertFollowPushPending. An ingress reads an existing target. While
   constructing its write, another ingress adds a push or a flush empties
   the target and the next writer re-inserts it at revision zero. *)
EXTENDS Naturals
CONSTANTS CheckGeneration, CheckRevision, TagAudience
VARIABLES generation, revision, payload, audience, read, stage
vars == <<generation,revision,payload,audience,read,stage>>
Init == /\ generation = 1 /\ revision = 0 /\ payload = {"a"}
        /\ audience = 1 /\ read = {"a"} /\ stage = "read"
ConcurrentMerge == /\ stage = "read" /\ stage' = "race"
                   /\ revision' = 1 /\ payload' = {"a","b"} /\ audience' = 2
                   /\ UNCHANGED <<generation,read>>
FlushAndRecreate == /\ stage = "read" /\ stage' = "race"
                    /\ generation' = 2 /\ payload' = {"b"} /\ audience' = 1
                    /\ UNCHANGED <<revision,read>>
Save ==
    /\ stage \in {"read","race"}
    /\ LET won == (~CheckGeneration \/ generation = 1) /\ (~CheckRevision \/ revision = 0)
       IN /\ payload' = IF won THEN read \cup {"c"} ELSE payload
          /\ revision' = IF won THEN revision + 1 ELSE revision
          /\ audience' = IF won \/ ~TagAudience THEN audience + 1 ELSE audience
          /\ stage' = IF won THEN "done" ELSE "retry"
    /\ UNCHANGED <<generation,read>>
Retry == /\ stage = "retry" /\ stage' = "done"
         /\ payload' = payload \cup {"c"} /\ revision' = revision + 1
         /\ audience' = audience + 1 /\ UNCHANGED <<generation,read>>
Next == ConcurrentMerge \/ FlushAndRecreate \/ Save \/ Retry
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ generation \in 1..2 /\ revision \in 0..2
          /\ payload \subseteq {"a","b","c"} /\ audience \in 1..4
          /\ read = {"a"} /\ stage \in {"read","race","retry","done"}
NoResurrection == generation = 2 => "a" \notin payload
KeepMerge == revision = 2 => "b" \in payload
OneDelta == stage = "done" => audience = 1 + revision
Done == <>(stage = "done")
=============================================================================
