-------------------------- MODULE IntegrationRefresh --------------------------
(* Integration OAuth token refresh across isolates, with a provider that rotates the
   refresh token on every use.
   Code: packages/worker/src/integrations/token-refresh.ts
           acquireTokenRefreshLease -> Claim; exchangeRefreshTokenWithLease -> Post, Store
         packages/worker/src/integrations/repo.ts
           claimIntegrationTokenRefreshLease (CAS on token_refreshed_at and lease expiry),
           resolveIntegrationRefreshTokenForLease (lease-fenced read),
           the lease-fenced token write, releaseIntegrationTokenRefreshLease -> Release
   The 60s lease outlasts the 30s provider POST timeout, so a live holder keeps it. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Isolates, None, MaxGen,
          LeaseOn,        \* current: the D1 lease and fenced read/write are used
          LeaseCanExpire  \* a holder outlives its lease (mutation: breaks the 60s > 30s bound)

VARIABLES stored,     \* refresh token generation stored in user_integrations
          refreshedAt,\* token_refreshed_at (one tick per stored token)
          provider,   \* the generation the provider accepts
          lease,      \* token_refresh_lease_id
          expired,    \* token_refresh_lease_expires_at has passed (the id stays until a new claim)
          pc, seen, got,
          failed      \* an auth-failure snapshot was written (user must reconnect)

vars == <<stored, refreshedAt, provider, lease, expired, pc, seen, got, failed>>

TypeOK == /\ stored \in 0..MaxGen /\ refreshedAt \in 0..MaxGen /\ provider \in 0..MaxGen
          /\ lease \in Isolates \cup {None} /\ expired \in BOOLEAN
          /\ pc \in [Isolates -> {"claim", "post", "store", "release", "done"}]
          /\ seen \in [Isolates -> 0..MaxGen]
          /\ got \in [Isolates -> 0..MaxGen]
          /\ failed \in BOOLEAN

Init == /\ stored = 0 /\ refreshedAt = 0 /\ provider = 0 /\ lease = None /\ expired = FALSE
        /\ pc = [i \in Isolates |-> "claim"]
        /\ seen = [i \in Isolates |-> 0]
        /\ got = [i \in Isolates |-> 0]
        /\ failed = FALSE

\* Each isolate saw an expired access token at token_refreshed_at = 0.
Claim(i) == /\ pc[i] = "claim"
            /\ \/ /\ ~LeaseOn
                  /\ pc' = [pc EXCEPT ![i] = "post"] /\ UNCHANGED <<lease, expired>>
               \/ /\ LeaseOn /\ (lease = None \/ expired) /\ refreshedAt = seen[i]
                  /\ lease' = i /\ expired' = FALSE /\ pc' = [pc EXCEPT ![i] = "post"]
               \/ /\ LeaseOn /\ refreshedAt # seen[i]   \* 'refreshed': use the stored token
                  /\ pc' = [pc EXCEPT ![i] = "done"] /\ UNCHANGED <<lease, expired>>
            /\ UNCHANGED <<stored, refreshedAt, provider, seen, got, failed>>

\* The provider POST with the stored refresh token; rotation makes the old one invalid.
Post(i) == /\ pc[i] = "post"
           /\ IF LeaseOn /\ lease # i
                THEN /\ pc' = [pc EXCEPT ![i] = "done"]        \* fenced read refuses
                     /\ UNCHANGED <<provider, got, failed>>
                ELSE IF stored = provider
                       THEN /\ provider' = provider + 1
                            /\ got' = [got EXCEPT ![i] = provider + 1]
                            /\ pc' = [pc EXCEPT ![i] = "store"]
                            /\ UNCHANGED failed
                       ELSE /\ failed' = TRUE                  \* invalid_grant
                            /\ pc' = [pc EXCEPT ![i] = "release"]
                            /\ UNCHANGED <<provider, got>>
           /\ UNCHANGED <<stored, refreshedAt, lease, expired, seen>>

\* The token write only lands while this isolate still holds the lease.
Store(i) == /\ pc[i] = "store"
            /\ IF ~LeaseOn \/ lease = i
                 THEN /\ stored' = got[i] /\ refreshedAt' = refreshedAt + 1
                 ELSE UNCHANGED <<stored, refreshedAt>>
            /\ pc' = [pc EXCEPT ![i] = "release"]
            /\ UNCHANGED <<provider, lease, expired, seen, got, failed>>

Release(i) == /\ pc[i] = "release"
              /\ lease' = IF lease = i THEN None ELSE lease
              /\ expired' = IF lease = i THEN FALSE ELSE expired
              /\ pc' = [pc EXCEPT ![i] = "done"]
              /\ UNCHANGED <<stored, refreshedAt, provider, seen, got, failed>>

\* Expiry only lets another isolate claim; the holder's fenced writes still land until then.
Expire == /\ LeaseCanExpire /\ lease # None /\ ~expired /\ pc[lease] \in {"post", "store"}
          /\ expired' = TRUE
          /\ UNCHANGED <<stored, refreshedAt, provider, lease, pc, seen, got, failed>>

Next == Expire \/ \E i \in Isolates : Claim(i) \/ Post(i) \/ Store(i) \/ Release(i)
Spec == Init /\ [][Next]_vars /\ \A i \in Isolates : WF_vars(Claim(i) \/ Post(i) \/ Store(i) \/ Release(i))

\* No one is told to reconnect because a sibling isolate rotated the token.
NoFalseReconnect == ~failed
\* When every refresh has finished, the stored token is the one the provider accepts.
StoredTokenWorks == (\A i \in Isolates : pc[i] = "done") => stored = provider

Terminates == <>(\A i \in Isolates : pc[i] = "done")
===============================================================================
