---
title: My agents migrated all of Kody to Effect in one day, then closed the PR
date: 2026-11-24
updated: 2026-11-30
description:
  I wanted Effect to win. After seven trials on slices, my agents moved Kody's
  whole server to Effect in one PR in one day, scored it against main on a
  frozen rubric, and closed it. How we tested it, and why agents do better
  without it.
order: 1
category: technical
---

_I first published this post on November 24, after seven rounds of trials on
slices of the codebase. I rewrote it on November 30, after my agents migrated
the whole Kody server to Effect._

**TL;DR:** I wanted Effect to win, so after seven smaller trials my agents
migrated all of Kody's server to Effect in one PR in one day (my agent's plan
said twelve weeks) and scored it blind against main. Effect lost (at most 42.4
out of 100, against at least 57.7 for main), mostly because my agents made more
silent mistakes writing Effect and caught fewer reading it. Maybe that's a
"skills issue," as I put it that night, but agents write Kody's code now, and
agents do better without Effect, so we closed the PR.

Jump to [the slice trials](#seven-rounds-on-slices),
[how we ran the comparison](#how-we-kept-it-honest), [the scores](#the-scores),
or [what we fixed in Kody](#what-we-fixed-in-kody-because-of-this).

## I wanted Effect to win

I'm not writing Kody's code by hand anymore. My agents are. So picking a library
because I like how it reads would be kind of silly. I'd be picking it for
someone else.

And I had a preference going in. Early in the first trial I told my agent, "I
mean to use effect." I also said that something that "catches bugs increases the
pit of success and that counts for a great deal." I meant both of those. I set
the bar like this: nothing merges until an agent recommends Effect and it's
truly the right long-term call.

That preference matters for how you read the rest of this. More than once, when
the evidence went against Effect, I was the one who wanted another round. After
round 4, I said finding bugs still felt like a good reason to use Effect, so we
kept going. After round 5, I asked whether XState would do the same job, so we
tested that too. After the November 24 version of this post went up, I
challenged the reasons Effect lost, and that challenge is what led to migrating
the whole codebase. If anything, I was trying pretty hard to find a way for
Effect to be right.

## Why I said no in 2024

In April 2024, I quote posted Matt Pocock sharing an Effect snippet. I compared
it to RxJS and said I'd never use it. I later deleted that post because it was
spicier than I like to be. Replying to Sebastian Lorenz from the Effect team in
that same thread,
[I wrote](https://x.com/kentcdodds/status/1784281743165731316): "I'm not talking
about overlap. I'm talking about perception. And the size of your API. It's
enormous. And it feels like writing a completely different language. Which is
why I'm not planning on using it."

Sebastian kindly said he was
["respectfully placing a counter bet"](https://x.com/thefubhy/status/1784275505971077240)
on my take. I always appreciated how gracious he was about it. If my agents had
picked Effect, I'd have happily called it a win for Sebastian, even though
technically I still wouldn't be the one writing it. 😄

My 2024 reasons were about me: the API is huge, and learning a whole new way to
write TypeScript wasn't worth it to me. Those reasons mostly don't apply
anymore. If my agents can write Effect well, then "it feels like a different
language to me" isn't a good reason to skip it. I think of libraries and
frameworks as tools for my agents now, and I want the ones they do their best
work with. That's the same reason we
[moved Kody from Remix 3 to TanStack Start](/blog/why-we-moved-kody-from-remix-3-to-tanstack-start).

## What I wanted Effect to do for us

The goal is a pit of success: the easy way to write server code should also be
the correct way. A contributor or agent in a hurry shouldn't be able to forget
an `await`, make an outbound call with no timeout, add a new failure that
surfaces as a 500, or skip a cleanup step, without something stopping them
before review.

[Effect](https://effect.website) is a serious contender for that. It's a
TypeScript library for typed errors, dependency injection, resource safety, and
structured concurrency. In Effect, the errors a function can fail with are part
of its type, so "you forgot to handle this" can be a compile error. That's a big
deal to me, and it's the main reason I wanted Effect to win.

## Seven rounds on slices

Before the full migration, my agents ran seven rounds of trials, each on one
slice of the codebase. Every trial PR was a draft marked do not merge, and none
of the trial code merged. The details are in the PRs, so here's the short
version:

| Round | What we tried                                                                                                                                                                                      | How it came out                                                                                        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1     | One agent converts the newsletter slice to Effect 4 and judges its own work ([#5450](https://github.com/kody-hq/kody/pull/5450))                                                                   | It recommended against Effect. The three bugs it found were each a five-line fix in plain TypeScript   |
| 2, 3  | Clean-room redos with guidance from Effect practitioners ([#5461](https://github.com/kody-hq/kody/pull/5461), [#5477](https://github.com/kody-hq/kody/pull/5477))                                  | The properties were real, but runtime startup went from 85.3 ms to 159.1 ms                            |
| 4     | Blind builders, Effect against careful Promises, with planted bugs and hidden follow-ups ([#5487](https://github.com/kody-hq/kody/pull/5487), [#5484](https://github.com/kody-hq/kody/pull/5484))  | Promises won. They caught 4 of 5 planted bugs, Effect caught 3                                         |
| 5     | Widen Effect to more code, with a blind bug hunter on main as a control                                                                                                                            | Effect's rules found 2 bugs the hunter missed. The hunter found more overall                           |
| 6     | Four arms (Effect, plain Promises, Promises plus lint and helpers, XState) on a weighted rubric                                                                                                    | Promises plus lint 7.67, XState 6.28, plain Promises 6.08, Effect 5.63                                 |
| 7     | Effect against Promises plus lint on a real request path, then Durable Objects and queues ([#5522](https://github.com/kody-hq/kody/pull/5522), [#5524](https://github.com/kody-hq/kody/pull/5524)) | Promises plus lint won 7.32 to 5.76 on the request path and 72.4 to 62.4 on Durable Objects and queues |

A few of those rounds changed where this went.

Rounds 2 and 3 happened because Effect folks replied on #5450 that our Effect
wasn't idiomatic Effect 4, and they were right. Thank you to
[@mj-meyer](https://github.com/mj-meyer) and
[@joelhooks](https://github.com/joelhooks) for that, and to
[@KrishRVH](https://github.com/KrishRVH) and
[@mikearnaldi](https://github.com/mikearnaldi), whose feedback on #5461 shaped
everything after it (one `ManagedRuntime` per isolate, convert shared helpers
once, Schema at the boundaries, measure a tree-shaken bundle, and compare
against a Promise baseline with the same telemetry and typed errors). I asked my
agent to thank them, apply all of it in a clean room where the builder couldn't
see earlier attempts, and keep the brief positive.

Round 4 was the first fair fight. Until then we'd compared Effect against main,
and rewriting any code carefully tends to improve it. So two builders rebuilt
the same background jobs, one in Effect and one in plain Promises held to the
same production bar, and neither knew the other existed. Other agents planted
bugs and made follow-up changes, and a judge that built none of it scored
everything. Promises won, and that's when I pushed back: finding bugs still felt
like a good reason to use Effect.

Round 5 was the first real evidence for Effect, and I was excited about it. Two
of Effect's rules (handle every error, give every outbound call a deadline)
found two real bugs that a careful blind hunt missed. But the hunter found more
bugs overall, and all the fixes shipped as small Promise changes
([#5501](https://github.com/kody-hq/kody/pull/5501),
[#5502](https://github.com/kody-hq/kody/pull/5502),
[#5503](https://github.com/kody-hq/kody/pull/5503)).

In round 6 I wanted to know if we could get those rules without Effect. Kody
already uses XState, so I asked whether it would catch the same bugs, and it got
its own arm. I also asked for a written rubric and a clear decision, and told
the judge the numbers don't decide this on their own: every score comes with a
written assessment, plus a section of things that get no points. My agent
proposed the weights and I approved them. That round is also when I set a rule
I've kept since: I'm not writing the code, so I want agents to make
technical-direction calls like this after their own rigorous investigation
instead of leaning on my taste. My job is to set the bar, push back when
something smells off, and read what comes back.

Round 7 took it to the code we actually ship. Effect's checks caught about 5 and
a half of 9 planted bugs (one was a partial catch), and the Promise lint rules
caught 5. All of those were caught by static checks, and four of them were the
same bugs in both. Effect's schema decoding found two real bugs on main, and we
kept that lesson by putting zod decoding at every edge where input arrives
([#5542](https://github.com/kody-hq/kody/pull/5542)). Effect also added about
168 KB gzip per Worker that loads it at startup, against 1.7 KB for the Promise
helpers.

That's where the November 24 version of this post ended.

## I wasn't satisfied

The more I thought about it, the less I liked the reasons Effect lost. On the
morning of November 29, I went through them with my agent:

- Bundle size and startup cost. The real user impact looked small to me. It's a
  cold start cost, and most requests don't pay it.
- Our limits are made up. I thought Cloudflare's limits were 10 MB compressed
  and about 1 second of startup CPU, and we were nowhere near those. The bundle
  caps in our repo are ones we set for ourselves. (The real size limit turned
  out to be even bigger. More on that below.)
- The slow checker. `effect:check` and the patched TypeScript it needs could run
  off the deploy path, as a PR-only job. Then they cost nothing on
  merge-to-live.
- Readability. Agents read Effect fine. So readability isn't a reason, and this
  time it wouldn't be scored at all.

And there was a bigger problem with everything we'd done so far: every trial
compared slices. A slice can't show you the benefits Effect only delivers once
the whole codebase speaks it, where typed errors flow end to end and every
service is a layer. If that's where Effect shines, seven rounds of slices would
never see it.

So I said let's migrate the whole codebase to Effect, for real, and let the
evidence decide.

## Twelve weeks, or one day

My agent came back at 9:38 AM with a thoughtful plan. Small PRs to main, a
bridge so unconverted code could call converted code, a lint rule to keep
converted directories in Effect, and checkpoints so stopping early would be
cheap. It estimated 120 to 200 PRs over 8 to 12 weeks, with 6 to 10 sessions
running in parallel.

I said no to that at 9:53. In my experience, agents overestimate this kind of
work because they copy human workflows. A human team needs twelve weeks because
people can't work in thirty places at once, but agents can. So I asked for one
PR with the full migration, done in about a day, with child sessions converting
in parallel and folding back into that one PR. Verify it on the preview deploy.
Merge it if it passes. Otherwise close it with the evidence.

My agent revised the plan and kept the method: baseline on main first, the
checker as a PR-only job, a comparison of what plain `tsc` catches versus
Effect's language service, hard stops measured against Cloudflare's limits
instead of ours, and a blinded evaluation against main.

At 9:56 AM I said: "go"

## How we kept it honest

I care about this part more than the result, because a rewrite this big is
really easy to fool yourself with.

By 10:05 AM, before a single line was converted, the scoring rubric was frozen,
and so was a private answer key of planted bugs. Nothing got decided after the
fact. The weights were my agent's proposal, and they were on the plan I said
"go" to:

| Section                   | Weight |
| ------------------------- | ------ |
| Bug prevention            | 35     |
| Correctness under change  | 20     |
| Operational quality       | 15     |
| User-facing runtime cost  | 15     |
| Ongoing cost (checks, CI) | 15     |

Readability wasn't on the list. I'd already conceded that one.

We measured main first. Over the previous five days, merge-to-live had a median
of 349 seconds (p90 1,190 s), PR validation a median of 945 seconds (p90 4,010
s), and Sentry had 36 issue classes in the last week. Bundle size and startup
CPU were measured for every Worker the same way they'd be measured on the
branch.

Then the planted bugs. Fourteen of them, each planted at the same spot in both
trees (main and the Effect branch), so both trees carried the same 14 semantic
bugs. For each one we recorded what caught it: plain `tsc`, Effect's language
service, lint and other checks, tests, or the blind hunter.

Each tree got its own bug hunter that knew nothing about the trial. The trees
were labeled X and Y, so a hunter couldn't know whether it was looking at Effect
or main, other than by reading the code.

Fresh agents also implemented the same three new features in each tree: a KV
batch delete, password lockout backoff, and webhook dead-letter handling with
backoff. The judge (an agent that built none of the code) had acceptance tests
the authors never saw, and every new defect cost a quarter point.

And the decision rule was one I couldn't wiggle out of: merge if it passes,
close with the evidence if it doesn't.

## The day of the migration

Devin ran the migration, and it spawned 64 child sessions over the day:
converters, fixers, a baseline runner, hunters, follow-up writers, and the
judge. All times are Mountain Time.

"All of Kody" meant all the server code: the main worker, the start server,
shared packages, background jobs, the push queue, and the small Workers. That's
about 650,000 lines, 307 capabilities, 17 Durable Objects, and 12 queue
consumers. We left out the code that gets bundled into users' Dynamic Workers,
because Effect there would add to a cold start users feel on every execute. We
also left out the React client, the CLI, the mock servers, and the desktop app.
zod stayed at the edges where input comes in and output goes out, with Effect
Schema inside.

**10:26 AM.** The foundation went in, with `effect:check` as a PR-only job:
exact `effect@4.1.7` and `@effect/language-service` 0.87.5, shared helpers for
outbound calls with named deadlines, one function (`runEdge`) as the only place
Effect turns back into a Promise, and a temporary `legacy()` bridge for code
that wasn't converted yet. The bridge count had to reach zero. The foundation
alone added 14 bytes to the platform Worker. Then 30 child sessions started
converting slices of 15,000 to 30,000 lines each, in parallel. That's more than
the 12 to 16 in the plan, to keep every slice small enough to finish in a day.
There was already one warning sign, though: the language-service check took 228
seconds before anything was even converted.

**10:59 AM.** Turns out our own measurements were off. Wrangler's dry run said
main's compressed upload for the origin Worker was already 13.0 MB (Wrangler
reports MB), past the 10 MiB compressed limit we were using as a hard stop, and
platform and runtime were at 87% and 82% of it. But origin deploys fine, so my
agent switched the hard stop to the per-Worker change from main: fail if any
Worker under 10 MiB on main went over it.

**11:49 AM.** All 30 slices converted and pushed, and the first real problem
showed up. Slices that called each other's newly converted functions with
`await` compiled just fine, and then skipped the call entirely. In one case that
skipped a credential grant check. 😱

**12:24 PM.** All 30 slices merged into one branch. It didn't build. Like, at
all. About 5,900 type errors (most of them in tests), about 4,400 places where
an Effect was awaited or left unused and would silently never run, and 431
bridges still in place. Fifteen fix sessions started in parallel, each owning a
group of files and their tests.

**1:28 PM.** An hour later it was down to roughly 30 type errors. That surprised
me.

**1:44 PM.** Draft PR [#5702](https://github.com/kody-hq/kody/pull/5702) opened.
It still had about 290 type errors, 109 awaited or unused Effects, and 108
bridges to work through.

**4:00 PM.** Typecheck, lint, format, and the awaited-Effect scan were all
clean, with zero bridges left. But 266 Node tests and 12 Workers tests still
failed, and 27 Workers tests crashed because Effect tried to hash Durable Object
handles. That one would have broken package apps, email, and community flows in
production. The first full `effect:check` took 784 seconds, and the language
service alone reported 6,133 findings.

**4:14 PM.** Six test-fix sessions finished. Along the way they found and fixed
about a dozen real bugs that the conversion had introduced and typecheck had
missed. `effect:check` took 524 seconds on a quiet machine and still crashed
partway through. The build failed too, because an OG image WASM import got
pulled in where it shouldn't have.

**5:08 PM.** The agents fixed both. `effect:check` got down to 176 seconds on 4
cores by running its projects in parallel. The build failure turned out to be
converted server code leaking about 1,500 Worker modules into the browser
bundle, and with that fixed, per-page client JS was 17 KiB gzip over main. The
last 4 test failures got fixed, and three of them were real bugs, including a
request-context leak I'll come back to.

**Evening.** My agent told me the PR had merge conflicts with main. I said:
"Let's handle conflicts when necessary, not before." Main takes about 90 PRs a
week, so resolving conflicts on a branch that might never merge would have been
wasted work.

**9:39 PM.** Bundle and startup numbers came in on the near-final tree. Every
Worker stayed inside Cloudflare's limits, but our own startup budget (160 ms)
and size caps failed. My agent raised those on the branch only, so CI wouldn't
block the preview.

**10:55 PM.** The judge's scores came in, and #5702 closed unmerged by the
decision rule. It touched 3,380 files in about 236 commits. The branch is kept
as evidence, linked from #5702.

From "go" to a closed PR took 13 hours, for a migration the plan said would take
twelve weeks. That's kind of wild, and it might be the most useful thing I
learned from all of this, Effect or not.

## The bugs typecheck missed

Here's a simplified version of the most common bug, with made-up names. One
slice converted a function to Effect:

```ts
// before
export async function checkGrant(user: User, credential: Credential) {
	// throws if the user can't use this credential
}

// after
export const checkGrant = Effect.fn('checkGrant')(function* (
	user: User,
	credential: Credential,
) {
	// fails if the user can't use this credential
})
```

Another slice, converted at the same time by a different agent, still called it
the old way:

```ts
await checkGrant(user, credential)
// TypeScript is happy. Nothing ran. The check never happened.
```

You can `await` any value in TypeScript. Awaiting an Effect just hands you the
Effect back without running it. There were about 4,400 of those. The agent had
to write its own scan to find them, and that scan became a required gate before
anything could ship.

And that wasn't the only kind of bug the conversion introduced:

- An Effect got used as a true/false value. An Effect object is always truthy,
  so the 30-day account-restore window check never ran.
- `tokenGet` returned an Effect that never ran instead of the token.
- Some typed errors turned into crashes and lost their mapped error codes.
- Effect tried to hash Durable Object handles, which crashed.
- Values cached with `Effect.cached` or a `Deferred` were shared across
  requests, so a continuation could resume inside a different request's context.
  That's a Workers-specific hazard, and it's the kind of thing that leaks data
  between users.

Every one of these was caught before merge. The scan, the tests, and the fix
sessions did their jobs. But none of them were caught by the type checker.
Catching this kind of thing at compile time was what I wanted Effect for.

## The scores

Here's the rubric, scored blind:

| Section (weight)                 | Main (Promise + lint) |         Effect |
| -------------------------------- | --------------------: | -------------: |
| 1. Bug prevention (35)           |                 14.50 |          12.88 |
| 2. Correctness under change (20) |                 13.18 |          10.51 |
| 3. Operational quality (15)      |         not run (≥ 0) | not run (≤ 15) |
| 4. User-facing runtime cost (15) |                    15 |              0 |
| 5. Ongoing cost (15)             |                    15 |            ≤ 4 |
| **Total**                        |            **≥ 57.7** |     **≤ 42.4** |

Even if Effect got every one of the 15 operational-quality points, it couldn't
catch main. So the rest of the checks (the real-flow matrix on the preview, an
interleaved latency run against a control preview of main
([#5699](https://github.com/kody-hq/kody/pull/5699)), the operational judge
pass, and the final full validate) were skipped. None of them could change the
outcome.

### Planted bugs

Same 14 bugs in each tree:

|                                                                 | Main |                     Effect |
| --------------------------------------------------------------- | ---: | -------------------------: |
| Caught by automated layers (tsc, language service, lint, tests) |    6 |                          6 |
| Caught only by Effect's language service                        |  n/a | 1 (an unawaited KV delete) |
| Caught by plain `tsc`                                           |    0 |                          0 |
| Found by the blind hunter                                       |   11 |                          8 |
| Found by anything                                               |   11 |                          9 |

The automated layers tied. Plain `tsc` caught nothing in either tree, so the
type system on its own didn't buy anything here. The one catch unique to Effect
came from its language service, which needs the patched TypeScript.

The big difference was the hunters. The one reading the Effect tree found 8 and
the one reading main found 11. Four bugs that the main hunter found slipped past
the Effect hunter: a cross-org cache-key leak, a password-reset comparison that
breaks when two events land in the same millisecond, a check-then-act race on
usage, and an RPC for "last used" tracking that blocked the request.

### Hidden follow-up specs

Hidden acceptance tests, minus a quarter point per new defect:

| Spec                        | Main             | Effect           |
| --------------------------- | ---------------- | ---------------- |
| KV batch delete             | 10/10, 0 defects | 10/10, 0 defects |
| Password lockout backoff    | 8/11, 2 defects  | 10/11, 2 defects |
| Webhook dead-letter/backoff | 12/12, 1 defect  | 11/12, 3 defects |

Effect did better on the lockout spec. Main did better on the webhook spec, with
fewer new defects.

### Runtime cost

Median of three Wrangler startup-CPU runs against main:

| Worker     | Compressed size | Startup CPU   |
| ---------- | --------------- | ------------- |
| origin     | +2.5%           | 96 to 114 ms  |
| platform   | +3.2%           | 225 to 338 ms |
| runtime    | +3.2%           | 133 to 219 ms |
| jobs       | +28%            | 16 to 32 ms   |
| push-queue | 6 to 30 KiB     | 0 to 25 ms    |

That's about 1.1 MB more gzip across 11 Workers. Every small Worker picks up a
floor of about 22 to 35 KiB just for having Effect in it. Platform startup went
up 50% and runtime went up 64%.

### Ongoing cost and partial adoption

`effect:check` took 176 seconds on 4 CPUs after parallelizing. The first version
took 524 to 784 seconds and crashed.

We looked at partial adoption too. Most of the cost is a per-Worker floor plus
startup time, and Effect brought no bug-prevention advantage to offset it. So
"just the Durable Objects" or "just the jobs Worker" pays most of the cost for
none of the benefit we hoped for.

## A "skills issue"?

The night we closed the PR, right after I read the results, I said this to my
agent:

> I think one interesting insight here is that the agent made mistakes with
> Effect. That may be a 'skills issue' but the priority should be what agents
> are good at and unless I'm misreading this, this test demonstrates that agents
> are better when not using effect because it kept adding silent bugs.

The evidence backs that up. My agents made a LOT of mistakes with Effect. We had
thousands of Effects that never ran, a restore check that silently passed, and
request state bleeding between requests 😬. And the hunter reading Effect code
found three fewer planted bugs than the hunter reading Promise code.

And yeah, maybe it's a skills issue. If you gave this codebase to a team of
people who've written Effect for years, I'd bet a lot of those mistakes never
happen. I believe that.

But Kody's priority is what agents are good at, because agents write Kody's
code. This test says that today, agents write and review plain async/await
better than they write and review Effect. The whole argument for Effect was that
it would make mistakes harder. For my agents, it made a new class of mistakes
easier, and the type checker didn't see them.

Here's the big caveat: this measured agents writing Effect in November 2026. It
doesn't tell you what Effect is capable of in the hands of expert humans. If
your code is written by people who know Effect deeply, this post isn't evidence
against you using it.

## Where my challenge was right

My November 29 pushback wasn't wrong across the board. Some of it held up:

- Effect fit inside Cloudflare's limits. After the run we learned that
  Cloudflare doesn't have a compressed size limit anymore, which is why origin
  deployed fine. The current limit is 64 MiB uncompressed, on every plan
  ([Cloudflare's docs](https://developers.cloudflare.com/workers/platform/limits/)).
  Thanks to CodeRabbit, the code review bot, for pointing that out. Measured the
  right way, main's origin Worker is about 48 MiB, or 75% of the limit, and
  Effect's was about 50 MiB. So it fit, but origin is the Worker to watch. Every
  startup stayed well under 1 second.
- The checker really can run off the deploy path. It ran as a PR-only workflow,
  and it didn't touch merge-to-live.
- The bundle caps really were self-imposed. Effect blew through them and still
  stayed inside the platform's limits.

And some of it didn't. The cold start cost got a lot bigger once the whole
codebase was in Effect (+50% startup CPU on platform and +64% on runtime). And
the benefit I was hoping a full migration would finally reveal, better bug
prevention, didn't show up. It went the other way.

## What Effect did well

Effect did a lot of things well, and I don't want that to get lost.

Its rules are good rules. In round 5, "handle every error" and "every outbound
call gets a deadline" found two real bugs that a careful hunt missed. In round
7, schema decoding at the edge found two real bugs on main. Both of those
lessons are in Kody now, written with zod, a deadline helper, and lint rules.
Effect taught us those, and I'm grateful.

In the full migration, Effect's language service caught a planted bug nothing
else caught (an unawaited KV delete), and the Effect tree did better on the
password lockout spec. Once you know Effect, the code reads fine. And the
earlier trials credited it with more consistent failure handling and better test
coverage than the Promise builds.

And the Effect community made this trial far better than it would have been.
@mj-meyer, @joelhooks, @KrishRVH, and @mikearnaldi took the time to tell us our
early Effect wasn't idiomatic and how to fix it. Every round after that was
fairer because of them. Thank you.

## What we fixed in Kody because of this

A trial that only produces a "no" isn't worth much to me. The slice trials
already gave us zod decoding at the edges, the deadline helper, and the
request-path lint rules ([#5542](https://github.com/kody-hq/kody/pull/5542)),
plus the round 5 bug fixes ([#5501](https://github.com/kody-hq/kody/pull/5501),
[#5502](https://github.com/kody-hq/kody/pull/5502),
[#5503](https://github.com/kody-hq/kody/pull/5503)). The full migration taught
us a few more things about our own platform, and those fixes are merged now.
Devin, which ran the migration, found or wrote up all three, and CodeRabbit
caught the size limit:

- [#5710](https://github.com/kody-hq/kody/pull/5710) adds a decision record to
  Kody's contributing docs: Promise plus required helpers plus lint, not Effect.
  It has the scores, the conversion hazards we hit (the ones above, plus
  `Effect<Effect>` values and server code leaking into the client bundle), and
  what would make us revisit. Without it, the next agent would happily propose
  Effect again. 😅
- [#5711](https://github.com/kody-hq/kody/pull/5711) fixes our weekly latency
  bench. It used to go green while measuring nothing when its token wasn't
  configured, which is why we had no production latency baseline the morning of
  the migration. Now it warns on scheduled runs and fails on manual ones.
  (Setting the token still needs a human, so that one's on us.)
- [#5712](https://github.com/kody-hq/kody/pull/5712) updates our startup budget
  docs with Cloudflare's real Worker size limit (64 MiB uncompressed), which
  Wrangler number to read, and how much headroom we have today.

## If you skipped to the end

Here's the whole thing.

### The question

Should Kody's server code use Effect, so the easy way to write it is also the
correct way? I wanted the answer to be yes.

### The slice trials (November 19 to 24)

Seven rounds on slices, the later ones blinded with planted bugs and an
independent judge. Effect lost every one, and from round 4 on, careful Promise
code (usually with lint rules) beat it. We kept Effect's best ideas in plain
TypeScript.

### The challenge (November 29)

I didn't buy the reasons Effect lost. The size and startup costs were far from
Cloudflare's limits, the checker could run off the deploy path, and readability
shouldn't count against Effect when agents read it fine. And slices can't show
whole-codebase benefits. So we migrated everything.

### The migration (November 29, one day)

My agent proposed 120 to 200 PRs over 8 to 12 weeks. I asked for one PR in one
day. The rubric and a private answer key of planted bugs were frozen at 10:05
AM, before any code changed. Thirty agents converted about 650,000 lines in
parallel. Fifteen more fixed about 5,900 type errors and about 4,400 Effects
that silently never ran. The fold-in scan and the tests caught real bugs
typecheck missed, including a skipped credential grant check, a skipped restore
window check, and request context leaking between requests. PR #5702 touched
3,380 files.

### The result

Main scored at least 57.7 and Effect at most 42.4, so the PR closed by the rule
we set that morning. Automated checks caught 6 of 14 planted bugs in each tree,
and plain `tsc` caught none in either. The blind hunter on main found 11, and
the one on the Effect tree found 8. Platform startup CPU went from 225 to 338
ms, runtime from 133 to 219 ms, and total gzip grew about 1.1 MB. Cloudflare's
limits still passed.

### Why we decided

The numbers made it clear, but the reason I'm comfortable with it is the bugs.
Agents made more mistakes writing Effect and found fewer mistakes reading it,
and the mistakes they made were invisible to the type checker. That says nothing
about Effect's ceiling with expert humans.

## What I'd tell you

If you're making a call like this for a codebase agents write, here's what I
learned:

- Test with the agents who'll write the code. Your taste (and mine) is a poor
  proxy for what they do well.
- Freeze the rubric and the answer key before you start, and write down what
  happens if it fails. That's what let me close a PR I'd spent a day on without
  arguing with myself.
- Blind everything you can. Builders, hunters, and the judge should know as
  little as possible about what you hope happens.
- Plant bugs. Bugs that agents happen to report are a much weaker signal than
  bugs you know are there.
- Don't trust a slice to tell you about the whole. And don't trust a twelve-week
  plan from an agent either. Ask what it would take to do it in a day.
- Steal the good ideas. Most of what I wanted from Effect turned out to be a few
  patterns we could keep without switching runtimes.

I went into this hoping Effect would win, and I gave it about every chance I
could think of. It didn't, and I'm at peace with that. Kody's server stays on
async/await with required helpers, lint rules, and zod at the edges.

Thanks to everyone who gave feedback along the way. This got a lot better
because of you. Good luck!

P.S. If you want to dig in, the full migration is
[#5702](https://github.com/kody-hq/kody/pull/5702), with the closing evidence in
its last comment, and the control preview of main is
[#5699](https://github.com/kody-hq/kody/pull/5699). The slice trials are
[#5450](https://github.com/kody-hq/kody/pull/5450),
[#5461](https://github.com/kody-hq/kody/pull/5461),
[#5477](https://github.com/kody-hq/kody/pull/5477), round 4 Effect
[#5487](https://github.com/kody-hq/kody/pull/5487) and Promise
[#5484](https://github.com/kody-hq/kody/pull/5484), and round 7 Effect
[#5522](https://github.com/kody-hq/kody/pull/5522) and Promises plus lint
[#5524](https://github.com/kody-hq/kody/pull/5524) with their follow-ups
([#5525](https://github.com/kody-hq/kody/pull/5525) to
[#5530](https://github.com/kody-hq/kody/pull/5530)). What we adopted from all of
it shipped in [#5542](https://github.com/kody-hq/kody/pull/5542).
