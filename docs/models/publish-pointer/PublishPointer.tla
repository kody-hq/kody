---------------------------- MODULE PublishPointer ----------------------------
(* Package publish finalize: the published_commit pointer and its KV snapshot.
   Code: packages/worker/src/repo/external-publish.ts
     publishExternalRefSource            -> Read (fast-forward gate on a read of entity_sources)
     finalizePublishedEntitySource       -> WriteSnapshot, MovePointer, Project*, Seal
   Code: packages/worker/src/repo/entity-sources.ts
     updateEntitySource                  -> MovePointer and the projection-failure revert
     CasMove / CasRevert / KeepSnapshot  -> the proposed fix (WHERE published_commit IS ?)
   Each publisher runs in its own repo-session Durable Object (external-publish-<source>,
   its -retry-N attempts, external-reconcile-<source>, approve-publish-<package>), so two
   finalizes for one source can interleave. Each D1 statement is one atomic step. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Publishers,   \* concurrent finalize runs for one source
          Commit,       \* Commit[p]: the commit publisher p promotes
          Base,         \* commit published before the runs start
          Desc,         \* set of <<older, newer>> pairs: newer descends from older
          CasMove,      \* fix: pointer move is compare-and-set on the commit read
          CasRevert,    \* fix: projection-failure revert only while published_commit is still the failed commit
          KeepSnapshot  \* fix: a failed finalize leaves the commit-keyed snapshot in KV

Commits == {Base} \cup {Commit[p] : p \in Publishers}
DescOrEq(a, b) == a = b \/ <<a, b>> \in Desc

VARIABLES published,   \* entity_sources.published_commit
          serving,     \* entity_sources.serving_commit (last built commit)
          snaps,       \* commits with a published source snapshot in KV
          pc,          \* publisher step
          prev,        \* previousPublishedCommit read by the publisher
          wrote,       \* wrotePublishedSnapshot
          reported     \* publishers that told their caller "published"

vars == <<published, serving, snaps, pc, prev, wrote, reported>>

TypeOK == /\ published \in Commits
          /\ serving \in Commits
          /\ snaps \subseteq Commits
          /\ pc \in [Publishers -> {"read", "snap", "move", "project", "done"}]
          /\ prev \in [Publishers -> Commits]
          /\ wrote \in [Publishers -> BOOLEAN]
          /\ reported \subseteq Publishers

Init == /\ published = Base
        /\ serving = Base
        /\ snaps = {Base}
        /\ pc = [p \in Publishers |-> "read"]
        /\ prev = [p \in Publishers |-> Base]
        /\ wrote = [p \in Publishers |-> FALSE]
        /\ reported = {}

\* publishExternalRefSource: read the source row, refuse a non-fast-forward tip.
Read(p) == /\ pc[p] = "read"
           /\ prev' = [prev EXCEPT ![p] = published]
           /\ pc' = [pc EXCEPT ![p] = IF DescOrEq(published, Commit[p]) THEN "snap" ELSE "done"]
           /\ UNCHANGED <<published, serving, snaps, wrote, reported>>

\* work.writeSnapshot: the commit-keyed snapshot is (re)written before the pointer moves;
\* it reports written: true whenever runtime artifacts are on.
WriteSnapshot(p) == /\ pc[p] = "snap"
                    /\ snaps' = snaps \cup {Commit[p]}
                    /\ wrote' = [wrote EXCEPT ![p] = TRUE]
                    /\ pc' = [pc EXCEPT ![p] = "move"]
                    /\ UNCHANGED <<published, serving, prev, reported>>

\* updateEntitySource(publishedCommit = new): WHERE id = ? AND user_id = ?
MovePointer(p) == /\ pc[p] = "move"
                  /\ IF CasMove /\ published # prev[p]
                       THEN /\ pc' = [pc EXCEPT ![p] = "done"]   \* superseded: nothing moved
                            /\ UNCHANGED published
                       ELSE /\ published' = Commit[p]
                            /\ pc' = [pc EXCEPT ![p] = "project"]
                  /\ UNCHANGED <<serving, snaps, prev, wrote, reported>>

\* refreshProjection and the credential stamp succeed; the publish is sealed and reported.
\* advanceServingCommit then moves serving_commit only while published_commit still names it.
ProjectOk(p) == /\ pc[p] = "project"
                /\ reported' = reported \cup {p}
                /\ serving' = IF published = Commit[p] THEN Commit[p] ELSE serving
                /\ pc' = [pc EXCEPT ![p] = "done"]
                /\ UNCHANGED <<published, snaps, prev, wrote>>

\* Projection throws: revert the pointer, then delete the new snapshot when the commit moved.
ProjectFail(p) == /\ pc[p] = "project"
                  /\ IF CasRevert
                       THEN published' = IF published = Commit[p] THEN prev[p] ELSE published
                       ELSE published' = prev[p]
                  /\ snaps' = IF wrote[p] /\ prev[p] # Commit[p] /\ ~KeepSnapshot
                                 THEN snaps \ {Commit[p]} ELSE snaps
                  /\ pc' = [pc EXCEPT ![p] = "done"]
                  /\ UNCHANGED <<serving, prev, wrote, reported>>

Next == \E p \in Publishers :
          Read(p) \/ WriteSnapshot(p) \/ MovePointer(p) \/ ProjectOk(p) \/ ProjectFail(p)

Spec == Init /\ [][Next]_vars /\ \A p \in Publishers : WF_vars(Read(p) \/ WriteSnapshot(p) \/ MovePointer(p) \/ ProjectOk(p))

AllDone == \A p \in Publishers : pc[p] = "done"

\* The commit that published_commit names always has a snapshot ("Published snapshot ... was not found").
SnapshotServed == published \in snaps

\* The pointer never moves to a commit that is not a descendant of what it named before,
\* except a publisher undoing its own failed move.
NoBackwardMove == [][ \/ published' = published
                      \/ <<published, published'>> \in Desc
                      \/ \E p \in Publishers : pc[p] = "project" /\ published = Commit[p]
                                               /\ published' = prev[p] ]_vars

\* A publish reported to its caller is not silently undone: when every run has finished,
\* the pointer names that commit or a descendant of it.
NoLostPublish == AllDone => \A p \in reported : DescOrEq(Commit[p], published)

Terminates == <>AllDone
===============================================================================
