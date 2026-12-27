---
date: 2026-12-26
status: accepted
superseded_by: null
---
# AI check choices

**Decision:** Every language check asks `resolveCheck(db, recipe)` in `packages/ai/src/routing.ts`
which model it uses. Nothing else decides, and there is no older setting to fall back to.

**Rationale:**
- Each step follows the main model unless the owner picked a profile for it. One switch turns all of
  them off. `resolveCheck` answers with a usable model or one reason to wait.
- A profile points at a connection. A binding is the evidence last confirmed for that connection
  (an endpoint and key version, or a checked account), so confirming the same account again
  leaves every choice in place.
- Language work has no job pin. The writer resolves the choice at inspection and again at admission,
  so an edit or Off between the two stops the send. Pins remain for embedding spaces.
- Saved results keep provider, model and profile revision. A result from the same provider and model
  is reused whatever connection made it. A model change does not sweep Attention: what was
  settled stays until its inputs change.
- Waiting checks move to the connection their step uses now (`AiCheckRetries.follow`) and keep the
  due time, phase and saved reason. A check stopped under another model may try the new one. With no
  connection they wait on `needs-setup:check:<recipe>`.

**Constraints:** An answer is dropped at publication if its revision or connection binding was
replaced. Off lets a call that already left publish. Maintenance commands obey Off; the Attention lab
scores a chosen model regardless. How a call then leaves
is in [one sender](ai-one-sender.md).

**Rejected:**
- Keep the seven task routes beside the choices — two answers let checks go out while Settings
  said AI was off.
- Tie a profile to a binding — signing in again would orphan every choice.
- Pin language jobs — a pin outlives the owner's edit.
