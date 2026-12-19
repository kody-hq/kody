------------------------------ MODULE BucketOwner ------------------------------
(* registerStorageBucket schedules its D1 write independently of a
   StorageRunner mutation. A late registration runs after the package
   and its inventory moved to B. The same isolate will see the package
   back on A when an owner adds another facet. *)
CONSTANTS TestOwner, DropOnMiss, IgnoreOther
VARIABLES phase, duplicate, cached, facet, other
vars == <<phase,duplicate,cached,facet,other>>
Init == /\ phase = "moved" /\ duplicate = FALSE /\ cached = TRUE
        /\ facet = FALSE /\ other = FALSE
Late == /\ phase = "moved" /\ phase' = "reverse"
        /\ duplicate' = ~TestOwner /\ cached' = (~TestOwner \/ ~DropOnMiss)
        /\ UNCHANGED <<facet,other>>
Reverse == /\ phase = "reverse" /\ ~duplicate /\ phase' = "here"
           /\ UNCHANGED <<duplicate,cached,facet,other>>
Register == /\ phase = "here" /\ phase' = "done"
            /\ facet' = ~cached /\ other' = IgnoreOther
            /\ UNCHANGED <<duplicate,cached>>
Next == Late \/ Reverse \/ Register
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"moved","reverse","here","done"}
          /\ duplicate \in BOOLEAN /\ cached \in BOOLEAN
          /\ facet \in BOOLEAN /\ other \in BOOLEAN
UniqueOwner == ~duplicate
FreshFacet == phase = "done" => facet
OtherBucket == phase = "done" => other
Done == <>(phase = "done")
=============================================================================
