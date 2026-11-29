---- MODULE MCPublishPointer ----
\* Bounds for PublishPointer: two runs on one source, a linear history p0 -> c1 -> c2.
EXTENDS PublishPointer
CONSTANTS a, b, p0, c1, c2
MCCommit == [x \in {a, b} |-> IF x = a THEN c1 ELSE c2]
MCDesc == {<<p0, c1>>, <<p0, c2>>, <<c1, c2>>}
\* Both runs promote the same commit (a -retry-N attempt while attempt 1 still runs).
MCSameCommit == [x \in {a, b} |-> c1]
====
