------------------------------ MODULE OrderedChoice ------------------------------
(* recordMarketingVerifiedAccount, setMarketingOptIn, mirrorNewsletterOptOut.
   A confirmed signup at t=1 repeats the same choice at t=3. Verification
   can attach an account before or after the repeat. The account receives
   a delayed update at t=2 or an explicit opt-out at the same time t=3. *)
EXTENDS Naturals
CONSTANTS InheritLatest, DateRepeat, MirrorRepeat, RejectOlder, MirrorEqual
VARIABLES signupTime, publicOn, accountTime, accountOn, verified, repeated, event
vars == <<signupTime,publicOn,accountTime,accountOn,verified,repeated,event>>
Init == /\ signupTime = 1 /\ publicOn = TRUE
        /\ accountTime = 0 /\ accountOn = FALSE
        /\ verified = FALSE /\ repeated = FALSE /\ event = 0
Verify == /\ ~verified /\ verified' = TRUE /\ accountOn' = TRUE
          /\ accountTime' = IF InheritLatest THEN signupTime ELSE 1
          /\ UNCHANGED <<signupTime,publicOn,repeated,event>>
Repeat == /\ ~repeated /\ repeated' = TRUE
          /\ signupTime' = IF DateRepeat THEN 3 ELSE signupTime
          /\ accountTime' = IF verified /\ MirrorRepeat /\ DateRepeat THEN 3 ELSE accountTime
          /\ UNCHANGED <<accountOn,publicOn,verified,event>>
OptOut(t) ==
    /\ event = 0 /\ verified /\ repeated /\ event' = t
    /\ LET update == ~RejectOlder \/ t >= accountTime
           mirror == update /\ (t > signupTime \/ (t = signupTime /\ MirrorEqual))
       IN /\ accountOn' = IF update THEN FALSE ELSE accountOn
          /\ accountTime' = IF update THEN t ELSE accountTime
          /\ publicOn' = IF mirror THEN FALSE ELSE publicOn
          /\ signupTime' = IF mirror THEN t ELSE signupTime
    /\ UNCHANGED <<verified,repeated>>
Next == Verify \/ Repeat \/ OptOut(2) \/ OptOut(3)
Spec == Init /\ [][Next]_vars
TypeOK == /\ accountTime \in 0..3 /\ signupTime \in 1..3 /\ event \in {0,2,3}
          /\ publicOn \in BOOLEAN /\ accountOn \in BOOLEAN
          /\ verified \in BOOLEAN /\ repeated \in BOOLEAN
LatestPublic == repeated => signupTime = 3
LatestAccount == verified /\ repeated /\ event = 0 => accountTime = 3
NoStaleOptOut == event = 2 => accountOn
EqualTimeChoice == event = 3 => ~accountOn /\ ~publicOn
=============================================================================
