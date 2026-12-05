---
id: first_win
title: Send a welcome email and save the reply as memory
summary:
  Optional email and memory onboarding. Send to the verified account address,
  wait for the person to reply, read the stored message, and save useful facts
  as shared memories.
category: platform
audience: agents
---

# Send a welcome email and save the reply as memory

Use the connected agent to send one email and turn the reply into memory. This
optional loop needs an authorized MCP host and verified account email. Use
[First build](./quick-example.md) instead to save working code.

## Send and wait

1. Call `emailSend` with the verified identity email as `to`, even if the
   account has another default destination. Use the exact subject below. Ask for
   their name, work, and what they do for fun. Invite them to reply to the same
   message.
2. Tell them the exact subject and From address from the response. Extra
   verified destinations do not change the From address. See
   [Email primitives](../use/email-primitives.md).
3. Ask them to check their personal inbox (and spam or promotions), reply, and
   come back to chat to say **replied**. End your turn; do not poll or schedule
   a job.

```text
Welcome to Kody: reply to introduce yourself
```

## Read and remember

When they say **replied**, find the message once with `emailMessageSearch` using
the subject (or inbound `emailMessageList`). Read the matched body with
`emailMessageGet`. If it has not landed, ask them to check back rather than
polling.

Call `metaMemoryVerify`, then `metaMemoryUpsert` for facts worth keeping. Tell
them exactly what you saved. Do not create a package, workflow, or job during
this loop.

## Troubleshooting

- **Unverified email:** pause until they verify the account address.
- **No welcome mail:** check the destination and spam. Find the stored outbound
  copy at `/@<slug>/-/email`. Say so before resending.
- **No stored reply:** have them reply to the original message from an address
  on the account.
- **No Kody tools:** start a fresh chat. If tools are still missing, return to
  [Get started](/onboarding).

## Try it

> Read `guide:first_win` from Kody and walk me through the email and memory loop
> one step at a time.

Afterward, offer one next step: [First run](./onboarding.md),
[First build](./quick-example.md),
[connecting another agent](./connect-your-agent.md#connect-a-second-agent), or a
service setup via [OAuth](./oauth.md) or
[a saved secret](./account-secret-setup.md). Use the same deployment for all
Kody links.
