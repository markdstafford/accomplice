---
date: 2026-12-26
status: accepted
superseded_by: null
---
# One sender for every model call

**Decision:** Every language call goes through `broker` in `ai-broker.ts`: look up the choice,
prepare without sending, get a permit the database has saved, send, settle. Providers differ only
inside `ai-adapters.ts`.

**Rationale:**
- Preparing is slow (Claude starts a process), so it comes before the permit. The writer reads
  the choice again when it saves the permit, and records the send as possible in the same turn.
- An edit withdraws open permits before the owner gets a reply. The adapter takes its permit in the
  same turn as it sends, so after a reply to Off, a new model or a disconnect, nothing more leaves. A
  withdrawn send is recorded as not sent.
- The writer checks the switch for every prompt, including the tests of a paused provider and after a
  timeout. Those wait on `ai-off`. Reading a model list or looking at an account sends no prompt, so
  the owner can do both while AI is off.
- One ledger (`ai_subscription_calls`) holds unsettled sends for every provider, by connection and
  by input. A question that may be with a provider is not asked again through another one.
- An unowned send closes only its own connection. `AiRuntime.settleUnowned` closes it at startup,
  before any saved check is released,
  and when the connection's saved checks are next released.
- API keys recover by a test request. Accounts recover by a look, which sends nothing, and then
  one real check. Both use the same saved waits.
- All providers share the retry rules. An unusable answer gets the ordinary repair.

**Constraints:** An answer to a call that left before Off may publish. After a disconnect, or a new
model or account, it settles usage only. A send that met the wrong account or payment is held until
the owner reviews it, with a matching look newer than the send. A recheck alone never ends a hold.
A send is held only while its connection shows a review. An answer that arrives after a new sign-in
to the same account still starts one. After a change of account there is nothing to review, so the
send closes as unknown. A start does the same for a held send that has no review.
The adapter measures its input before a permit is asked for.

**Rejected:**
- Separate senders per provider — each had its own pause check, and the checks disagreed.
- Hold one lock from permit to answer — Off would wait for a slow model.
- Check the switch only when the permit is saved — Off could commit before the request left.
