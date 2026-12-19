------------------------------ MODULE AvatarPreview ------------------------------
(* avatar.ui_crop in client/routes/avatar-crop-state.ts and its .node.test.ts.
   account-avatar-editor.tsx tags decodes with the selected file generation.
   Two successful decodes can finish in either order. Before applying, the
   editor may replace the file once. The first preparation can fail and the
   user can try again. Stop at the second APPLY, before any upload. *)
EXTENDS Naturals
CONSTANTS CheckGeneration, ClearPreview, ClearPrepareError
VARIABLES file, pending, phase, preview, attempts, error
vars == <<file, pending, phase, preview, attempts, error>>
Init == /\ file = 1 /\ pending = {1} /\ phase = "decoding"
        /\ preview = 0 /\ attempts = 0 /\ error = FALSE
Replace == /\ file = 1 /\ attempts = 0
           /\ file' = 2 /\ pending' = pending \cup {2} /\ phase' = "decoding"
           /\ preview' = IF ClearPreview THEN 0 ELSE preview
           /\ UNCHANGED <<attempts,error>>
Decode(i) == /\ i \in pending /\ pending' = pending \ {i}
             /\ IF phase = "decoding" /\ (i = file \/ ~CheckGeneration)
                THEN /\ phase' = "ready" /\ preview' = i
                ELSE UNCHANGED <<phase,preview>>
             /\ UNCHANGED <<file,attempts,error>>
Apply == /\ phase \in {"ready","prepare_error"} /\ attempts < 2
         /\ phase' = "applying" /\ attempts' = attempts + 1
         /\ error' = IF ClearPrepareError THEN FALSE ELSE error
         /\ UNCHANGED <<file,pending,preview>>
PrepareError == /\ phase = "applying" /\ attempts = 1
                /\ phase' = "prepare_error" /\ error' = TRUE
                /\ UNCHANGED <<file,pending,preview,attempts>>
Next == Replace \/ (\E i \in pending : Decode(i)) \/ Apply \/ PrepareError
Spec == Init /\ [][Next]_vars
TypeOK == /\ file \in 1..2 /\ pending \subseteq {1,2}
          /\ phase \in {"decoding","ready","applying","prepare_error"}
          /\ preview \in 0..2 /\ attempts \in 0..2 /\ error \in BOOLEAN
CurrentImage == phase # "decoding" => preview = file
EmptyDuringDecode == phase = "decoding" => preview = 0
CleanApply == phase = "applying" => ~error
=============================================================================
