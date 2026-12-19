------------------------------ MODULE DefaultRun ------------------------------
(* runNewEnablementPlans and ensureOwnerCronEnablementForJob both
   check for existing rows before constructing their insert. Let a pair
   of readers see the empty set, then interleave either commit and
   a disable. Explicit extra instances are a separate user request. *)
CONSTANTS GuardDefault, GuardOwner, RespectOff, CheckHistory, AllowExtra
VARIABLES path, writers, rows, disabled, wrong, extra
vars == <<path,writers,rows,disabled,wrong,extra>>
Both == {"a","b"}
Init == /\ path \in {"ordinary","owner"} /\ writers = Both
        /\ rows = {} /\ disabled = {} /\ wrong = FALSE /\ extra = FALSE
Insert(w) == LET guard == IF path = "ordinary" THEN GuardDefault ELSE GuardOwner
                 guardOff == IF path = "owner" THEN RespectOff ELSE CheckHistory
                 occupied == (guard /\ rows # {}) \/ (guardOff /\ disabled # {})
                 apply == ~occupied
             IN /\ w \in writers /\ writers' = writers \ {w}
                /\ rows' = IF apply THEN rows \cup {w} ELSE rows
                /\ wrong' = (apply /\ disabled # {})
                /\ UNCHANGED <<path,disabled,extra>>
Disable == /\ rows # {} /\ disabled = {} /\ disabled' = rows /\ rows' = {}
           /\ UNCHANGED <<path,writers,wrong,extra>>
Instance == /\ path = "ordinary" /\ writers = {} /\ rows # {} /\ ~extra
            /\ extra' = TRUE /\ rows' = IF AllowExtra THEN rows \cup {"manual"} ELSE rows
            /\ UNCHANGED <<path,writers,disabled,wrong>>
Next == (\E w \in Both: Insert(w)) \/ Disable \/ Instance
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ path \in {"ordinary","owner"} /\ writers \subseteq Both
          /\ rows \subseteq (Both \cup {"manual"}) /\ disabled \subseteq (Both \cup {"manual"})
          /\ wrong \in BOOLEAN /\ extra \in BOOLEAN
SingleDefault == ~(Both \subseteq rows)
NoStaleRevival == ~wrong
ExplicitHonored == extra => "manual" \in (rows \cup disabled)
Done == <>(writers = {})
=============================================================================
