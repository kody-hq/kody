------------------------------ MODULE FollowSuffix ------------------------------
(* upsertFollowPushPending and listFollowPushRecipients. Push A lands
   before a pause and resume or a published-only edit. B can land later.
   The two commits fit in the cap. A revision is a logical value even
   when the edits are made in the same millisecond. *)
EXTENDS Naturals
CONSTANTS Advance, ResetSuffix, CarryPush, JoinLive
VARIABLES edit, revision, stored, retained, arrived, delivered, done
vars == <<edit,revision,stored,retained,arrived,delivered,done>>
Init == /\ edit = "none" /\ revision = 1 /\ stored = 1
        /\ retained = 1 /\ arrived = FALSE /\ delivered = {} /\ done = FALSE
Resume == /\ edit = "none" /\ edit' = "resume"
          /\ revision' = IF Advance THEN 2 ELSE 1
          /\ UNCHANGED <<stored,retained,arrived,delivered,done>>
PublishedOnly == /\ edit = "none" /\ edit' = "published" /\ revision' = 2
                 /\ stored' = IF CarryPush THEN 2 ELSE 1
                 /\ UNCHANGED <<retained,arrived,delivered,done>>
PushB == /\ edit # "none" /\ ~arrived /\ ~done /\ arrived' = TRUE
         /\ retained' = IF ResetSuffix /\ revision # stored THEN 1 ELSE 2
         /\ stored' = revision
         /\ UNCHANGED <<edit,revision,delivered,done>>
Deliver ==
    /\ edit # "none" /\ ~done /\ done' = TRUE
    /\ delivered' = CASE JoinLive /\ stored # revision -> {}
                      [] ~arrived -> {"a"}
                      [] retained = 1 -> {"b"}
                      [] OTHER -> {"a","b"}
    /\ UNCHANGED <<edit,revision,stored,retained,arrived>>
Next == Resume \/ PublishedOnly \/ PushB \/ Deliver
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ edit \in {"none","resume","published"} /\ revision \in 1..2
          /\ stored \in 1..2 /\ retained \in 1..2 /\ arrived \in BOOLEAN
          /\ delivered \subseteq {"a","b"} /\ done \in BOOLEAN
DistinctRevision == edit = "resume" => revision = 2
OwnSuffix == done /\ edit = "resume" /\ arrived => delivered = {"b"}
KeepPush == done /\ edit = "published" => "a" \in delivered
NoReplay == done /\ edit = "resume" /\ ~arrived => delivered = {}
=============================================================================
