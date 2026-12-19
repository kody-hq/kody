------------------------------ MODULE MachineRefresh ------------------------------
(* machineMenu enqueues resume then logs before the renderer subscribes.
   DesktopMachinePanel has just sent pause. Reconciliation may fail once.
   Single renderer and one machine, without navigation. *)
EXTENDS Sequences, Naturals
CONSTANTS QueueAll, AwaitRefresh, RequireSuccess
VARIABLES status, queue, slot, sent, stale
vars == <<status,queue,slot,sent,stale>>
Init == /\ status = "pause"
        /\ queue = IF QueueAll THEN <<"resume","logs">> ELSE <<"logs">>
        /\ slot = "empty" /\ sent = <<>> /\ stale = FALSE
StartRefresh == /\ status = "pause" /\ status' = "loading"
                /\ UNCHANGED <<queue,slot,sent,stale>>
Refresh == /\ status = "loading" /\ status' \in {"error","ready"}
           /\ UNCHANGED <<queue,slot,sent,stale>>
Retry == /\ status = "error" /\ status' = "ready"
         /\ UNCHANGED <<queue,slot,sent,stale>>
Ready == status = "ready" \/ (status = "loading" /\ ~AwaitRefresh)
         \/ (status = "error" /\ ~RequireSuccess)
Take == /\ slot = "empty" /\ Len(queue) > 0 /\ Ready
        /\ slot' = Head(queue) /\ queue' = Tail(queue)
        /\ UNCHANGED <<status,sent,stale>>
Send == /\ slot # "empty"
        /\ Ready
        /\ sent' = Append(sent,slot) /\ slot' = "empty"
        /\ stale' = (stale \/ status # "ready")
        /\ UNCHANGED <<queue,status>>
Next == StartRefresh \/ Refresh \/ Retry \/ Take \/ Send
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
Allowed == {<<>>,<<"resume">>,<<"logs">>,<<"resume","logs">>}
TypeOK == /\ status \in {"pause","loading","error","ready"}
          /\ slot \in {"empty","resume","logs"} /\ stale \in BOOLEAN
          /\ queue \in Allowed /\ sent \in Allowed
FirstInFirstOut == sent # <<"logs">>
FreshStatus == ~stale
Drained == <>(sent = <<"resume","logs">>)
=============================================================================
