------------------------------ MODULE GuestClaim ------------------------------
(* Claiming a guest account into a new account (convert in place).
   Code: packages/worker/src/guest/guest-claim-code.ts  code claim: DELETE the code (fence)
         packages/worker/src/app/handlers/auth-provider.ts  social-login claim: no fence
         packages/worker/src/guest/guest-claim.ts  convertGuestInPlace: readClaimableGuestUser
           (Check), then one db.batch (Batch): UPDATE users ... WHERE guest_expires_at IS NOT
           NULL (guarded), UPDATE orgs SET slug (unguarded), UPDATE handles (unguarded),
           guestConversionStatements; then the welcome email, audit, and events (Finish). *)
EXTENDS Naturals, FiniteSets

CONSTANTS Claimers,   \* each claimer is named by the username it picked
          Fenced,     \* claimers that consume a claim code first
          Guarded     \* fix: the batch writes orgs/handles only when its users row changed,
                      \* and the claim fails when it did not

VARIABLES isGuest,    \* users.guest_expires_at IS NOT NULL
          username,   \* users.username
          slug,       \* orgs.slug of the personal org
          codeLive,   \* guest_claim_codes row
          pc, won,
          welcomed    \* claimers that got the success answer and welcome email

vars == <<isGuest, username, slug, codeLive, pc, won, welcomed>>

TypeOK == /\ isGuest \in BOOLEAN
          /\ username \in Claimers \cup {"guest"}
          /\ slug \in Claimers \cup {"guest"}
          /\ codeLive \in BOOLEAN
          /\ pc \in [Claimers -> {"fence", "check", "batch", "finish", "done"}]
          /\ won \in [Claimers -> BOOLEAN]
          /\ welcomed \subseteq Claimers

Init == /\ isGuest = TRUE /\ username = "guest" /\ slug = "guest" /\ codeLive = TRUE
        /\ pc = [c \in Claimers |-> IF c \in Fenced THEN "fence" ELSE "check"]
        /\ won = [c \in Claimers |-> FALSE]
        /\ welcomed = {}

\* DELETE FROM guest_claim_codes WHERE person_id = ? AND code_hash = ?; 0 changes refuses.
Fence(c) == /\ pc[c] = "fence"
            /\ pc' = [pc EXCEPT ![c] = IF codeLive THEN "check" ELSE "done"]
            /\ codeLive' = FALSE
            /\ UNCHANGED <<isGuest, username, slug, won, welcomed>>

\* readClaimableGuestUser: already_claimed when the user is no longer a guest.
Check(c) == /\ pc[c] = "check"
            /\ pc' = [pc EXCEPT ![c] = IF isGuest THEN "batch" ELSE "done"]
            /\ UNCHANGED <<isGuest, username, slug, codeLive, won, welcomed>>

\* db.batch: one transaction; an UPDATE that matches no row does not abort it.
Batch(c) == /\ pc[c] = "batch"
            /\ LET usersChanged == isGuest IN
                 /\ isGuest' = FALSE
                 /\ username' = IF usersChanged THEN c ELSE username
                 /\ slug' = IF usersChanged \/ ~Guarded THEN c ELSE slug
                 /\ won' = [won EXCEPT ![c] = usersChanged \/ ~Guarded]
            /\ pc' = [pc EXCEPT ![c] = "finish"]
            /\ UNCHANGED <<codeLive, welcomed>>

\* recordGuestClaimed, scheduleFounderWelcomeEmail, and the { mode: 'new' } answer.
Finish(c) == /\ pc[c] = "finish"
             /\ welcomed' = IF won[c] THEN welcomed \cup {c} ELSE welcomed
             /\ pc' = [pc EXCEPT ![c] = "done"]
             /\ UNCHANGED <<isGuest, username, slug, codeLive, won>>

Next == \E c \in Claimers : Fence(c) \/ Check(c) \/ Batch(c) \/ Finish(c)
Spec == Init /\ [][Next]_vars /\ \A c \in Claimers : WF_vars(Fence(c) \/ Check(c) \/ Batch(c) \/ Finish(c))

\* One guest becomes one account: one success answer and welcome email.
OneClaim == Cardinality(welcomed) <= 1
\* The personal org's slug is the account's username.
SlugIsUsername == ~isGuest => slug = username

Terminates == <>(\A c \in Claimers : pc[c] = "done")
===============================================================================
