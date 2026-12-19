------------------------------ MODULE PromptLifetime ------------------------------
(* The registration UI in passkey-ceremony-state.ts. A second click
   may arrive while the page is loading options or waiting for the
   browser prompt. A previous request can still send a stale SETTLED
   or OPTIONS_OK event. We only track the spinner and prompt. *)
CONSTANTS WaitForBrowser, MatchOptions, MatchSettlement
VARIABLES phase, clicked, options, settled, duplicate, stale
vars == <<phase,clicked,options,settled,duplicate,stale>>
Init == /\ phase = "requesting" /\ clicked = FALSE /\ options = TRUE
        /\ settled = TRUE /\ duplicate = FALSE /\ stale = FALSE
Click == /\ phase # "idle" /\ ~clicked /\ clicked' = TRUE
         /\ duplicate' = (phase = "ceremony" /\ ~WaitForBrowser)
         /\ UNCHANGED <<phase,options,settled,stale>>
OldOptions == /\ phase = "requesting" /\ options /\ options' = FALSE
              /\ phase' = IF MatchOptions THEN phase ELSE "ceremony"
              /\ stale' = ~MatchOptions
              /\ UNCHANGED <<clicked,settled,duplicate>>
OldFinish == /\ phase # "idle" /\ settled /\ settled' = FALSE
             /\ phase' = IF MatchSettlement THEN phase ELSE "idle"
             /\ stale' = (stale \/ ~MatchSettlement)
             /\ UNCHANGED <<clicked,options,duplicate>>
Options == /\ phase = "requesting" /\ phase' = "ceremony"
           /\ UNCHANGED <<clicked,options,settled,duplicate,stale>>
Finish == /\ phase # "idle" /\ phase' = "idle"
          /\ UNCHANGED <<clicked,options,settled,duplicate,stale>>
Next == Click \/ OldOptions \/ OldFinish \/ Options \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"requesting","ceremony","idle"} /\ clicked \in BOOLEAN
          /\ options \in BOOLEAN /\ settled \in BOOLEAN /\ duplicate \in BOOLEAN /\ stale \in BOOLEAN
SinglePrompt == ~duplicate
MatchingRequest == ~stale
Released == <>(phase = "idle")
=============================================================================
