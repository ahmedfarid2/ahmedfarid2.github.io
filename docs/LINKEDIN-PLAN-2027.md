> Copy of the live plan doc (https://claude.ai/artifact/DJ8eU7PWnMzdgzsM6EzjTv) as of 21 Dec 2026. Not site content; nothing here is published. Supersedes LINKEDIN-PLAYBOOK.md and LINKEDIN-POSTS-30-DAYS.md (written for client acquisition, before the employed / no-offers rule).

# LinkedIn content plan — Ahmed Farid

Dec 21, 2026 · @Ahmed Farid · Draft only: nothing is posted until Ahmed approves.

## Diagnosis

The account has reach, not an audience. 29,003 people follow it, but in the last 365 days posts were seen 10,021 times by 3,281 people and earned 38 engagements (27 reactions, 5 comments, 0 reposts). That is an engagement rate of 0.38%. Typical posts reached 150 to 350 people, about 1% of followers. Read from LinkedIn analytics on 21 Dec 2026.

The writing is not the main problem. The two production stories (the auction race condition and the push-only webhooks) are strong, specific, senior writing, and they still got 295 and 257 impressions with one reaction each. The causes sit around the writing:

- **The ranker has no recent signal to trust.** No original post in about 3 months. Before that, around 18 posts drew almost no early engagement, so LinkedIn kept showing them only to a small in-network test group (79% of impressions were in-network).
- **Most posts looked templated.** One-line hook, arrow list, moral, “What’s your…? 👇”, four hashtags, a dark quote card. That reads as generic or AI-written to people and to the feed, and a question tacked on the end gives nobody a reason to comment.
- **The audience and the goal pull apart.** 41% of followers are entry level and 16% are in Cairo; the goal is respect from senior engineers and Dubai hiring managers. Generic career advice served neither group well.
- **The best stories were posted in the weakest format.** Long text with no visual and no question a reader could actually answer. They lost the first-hour test before anyone reached the good part.
- **No first-hour routine.** Nothing made sure people would reply in the first 60 to 90 minutes, the window LinkedIn uses to decide whether to show a post more widely.

What follows from this: keep the voice of the two stories, change the packaging (carousels and short video), post on a fixed rhythm, and earn the first hour with real replies.

## Strategy

**Positioning:** the senior engineer who shows how real-time SaaS breaks in production and how he keeps it correct. ChatGPT, Grok and Claude each answered on their own and all three landed here.

| Pillar | Share | What it covers | Who it serves |
| --- | --- | --- | --- |
| Production stories | 50% | Race conditions, event ordering, webhooks, sockets, rollbacks, multi-tenant mistakes. Each with the cause, the fix and the general rule. | Senior engineers and CTOs see judgment; juniors learn a pattern they will hit |
| Practical engineering lessons | 30% | One pattern taught visually: read-modify-write, idempotency, sequence numbers, Laravel queues, Next.js caching | Mainly the 41% entry-level audience; most likely to be saved |
| Senior judgment | 20% | Trade-offs and decisions: what he refuses to ship, what he checks in review, when a lock is the wrong fix | Hiring managers and peers |

**Decisions from the three-model vote** (2 of 3 wins; the full table is in Sources):

| Question | Decision | Vote |
| --- | --- | --- |
| Posts per week | 2 fixed + 1 optional | 3 of 3 |
| Days | Mon carousel, Wed text story, Fri short video (optional) | 2 of 3 |
| Time | Test 09:00 vs 11:00 Cairo (11:00 vs 13:00 Dubai) over weeks 1 to 4, then keep the winner | no majority, so test |
| Language | English posts; reply in Arabic when a commenter writes in Arabic | 2 of 3 (ChatGPT wanted 10% Arabic) |
| Polls | None in weeks 1 to 4 | 2 of 3 |
| Hashtags | 0 to 2, never a footer block | 3 of 3 |
| Arabic phone-safety shorts | Not cross-posted to LinkedIn; different topic, would blur what LinkedIn thinks the account is about | 3 of 3 |
| First post | The auction story rebuilt as a carousel | 3 of 3 |

**Rules that apply to every post**

- Draft only. Ahmed approves each post before it goes out; nothing is published for him.
- Only facts Ahmed has already stated or published. No invented numbers, durations or details. Where a post needs a detail he has not given, the draft marks it as a question.
- He is employed full time: no freelance or service offers, no “open to work” signals, no client names that are not already public, nothing confidential about the current employer. The webhook story already named the employer’s domain publicly; reposts describe it more generically.
- No external links in the post. If a link is truly needed, it goes in an edit after the first hour.
- Every post ends with a question a reader can answer from their own experience, not “What’s your take? 👇”.

## Calendar: 4 Jan to 31 Jan 2027

Week 0 (22 Dec to 3 Jan) is preparation, not posting: the last week of December is a holiday week on LinkedIn, and a comeback post deserves a full working week.

**Week 0 tasks**

- [ ] Ahmed approves or edits posts 1 to 3 below
- [ ] Build the post 1 carousel (8 slides, PDF, 1080×1350) in the existing dark style
- [ ] Start the daily commenting routine (see Engagement routine) so the account is active before post 1
- [ ] Optional headline change, Ahmed’s call: drop “Mobile” so the headline matches the Laravel and Next.js focus. Suggested: Senior Software Engineer · Real-time SaaS (Laravel, Next.js) · Writing about how production systems break
- [ ] Turn on notifications for 10 to 15 senior engineers and CTOs in Dubai and MENA, so their new posts show up early for commenting

| Week | Mon · carousel | Wed · text story | Fri · video (optional) |
| --- | --- | --- | --- |
| 1 (4–8 Jan) | Post 1: Two people won the same car | Post 2: Read-modify-write is everywhere | Post 3: the auction race in 50 seconds |
| 2 (11–15 Jan) | Post 4: Push-only webhooks need ordering in the payload | Post 5: The rollback is the plan | Post 6: sequence numbers in 50 seconds |
| 3 (18–22 Jan) | Idempotency for juniors: same request twice, one result | A multi-tenant mistake Ahmed has seen (needs his story) | Optional |
| 4 (25–29 Jan) | My code review checklist for real-time code | When a lock is the wrong fix (needs his story) | Optional |

Posting time alternates for the test: weeks 1 and 3 at 09:00 Cairo, weeks 2 and 4 at 11:00 Cairo. Ahmed keeps the 60 to 90 minutes after each post free to reply.

## Posts 1 to 6, ready for approval

Every fact below comes from Ahmed’s own published posts or is general engineering knowledge. Nothing about the auction or the webhooks has been added.

### Post 1 · Mon 4 Jan · carousel (8 slides, PDF)

**Slides**

1. Two people won the same car. *(small line)* Both bidders saw “You’re the highest bidder.”
2. It only happened in the last seconds of a live auction. Normal load: never. A room hammering one lot as the clock ran out: every time.
3. The cause: read the current high, compare, write it back. Two bids land milliseconds apart, both read the same value, both believe they won, both write. *(simple two-lane diagram)*
4. The obvious fix is a lock. We didn’t use one. A bidder who taps and waits thinks the auction is broken, and in the final ten seconds that is the whole product.
5. The fix: the current high lives in Redis, and a bid is one atomic increment that returns the new value. No gap between reading and writing. The server decides the order; the client never gets a vote.
6. One number everywhere: the result goes out over sockets to web, iOS and Android at the same moment, instead of each app polling its way to its own version. Bid to broadcast: under 200 ms.
7. The bug was never in the auction logic. It was the assumption that what I read a moment ago is still true when I write it. Same bug, other places: stock counters, seat reservations, single-use coupons, a balance you just checked.
8. If two clients can disagree about who won, the problem was never the clients. *(name, title)*

**Post text**

> Two people won the same car.
>
> In the last seconds of a live auction, both bidders saw “You’re the highest bidder.” One of them was wrong.
>
> The auction logic was correct. The bug was a read-modify-write: two bids a few milliseconds apart, both reading the same high, both writing.
>
> We didn’t fix it with a lock. A lock in the bid path makes bidders wait, and in the final ten seconds waiting is the product failing.
>
> The slides walk through what we did instead.
>
> Backend people: where have you seen read-modify-write pass code review because it only breaks under load?
>
> \#backend #redis

### Post 2 · Wed 6 Jan · text

> The most common race condition I know has nothing to do with threads.
>
> It’s three steps: read a value, check it, write it back.
>
> Fine on your laptop. Fine in staging. Fine for months in production. Then two requests land a few milliseconds apart, both read the same value, and both write.
>
> Where it hides:\
The stock counter that sells the last item twice.\
The seat two people both booked.\
The coupon that was “single use”.\
The balance checked just before a withdrawal.
>
> The fix is nearly always the same move: stop letting the app decide, and make the data store do the check and the write in one step.
>
> In SQL the condition goes inside the write: UPDATE products SET stock = stock - 1 WHERE id = ? AND stock > 0 If no row changed, you didn’t get it.
>
> In Laravel: Product::whereKey($id)->where(‘stock’, ‘>’, 0)->decrement(‘stock’), then check the count it returns.
>
> For anything single-use, a unique index beats any if-statement.
>
> The code always reads correctly, which is why it survives review.
>
> Which one have you actually seen break in production?

No hashtags. If a junior asks why not a transaction: reply that a transaction alone doesn’t stop two readers seeing the same value; it needs a row lock (lockForUpdate) or the condition inside the write.

### Post 3 · Fri 8 Jan · vertical video, 45 to 55 s (optional)

Remotion explainer in the existing style, English on-screen text. Voice: Ahmed’s cloned voice in English if the existing ElevenLabs quota allows, otherwise captions only with no voice.

| Time | On screen | Voice / caption |
| --- | --- | --- |
| 0–3 s | Two phones, both showing “You’re the highest bidder” | Two people won the same car. |
| 3–12 s | Countdown 00:03, taps stacking up | Only in the last seconds of a live auction, when everyone bids at once. |
| 12–22 s | Two request lanes: read 50 → read 50 → write → write | Both bids read the same high. Both think they won. Both write. |
| 22–30 s | Padlock appears, then a crossed-out hourglass | A lock fixes it, but bidders wait, and waiting is the product failing. |
| 30–42 s | One Redis box, one atomic step, then three screens (web, iOS, Android) with the same number | The high lives in Redis. One atomic step. The server picks the order and broadcasts it to every app. Under 200 ms. |
| 42–52 s | Text: read ≠ still true | The bug was never the auction. It was trusting a value I read a moment ago. |

Post text: one line plus the question from post 1. Same 0 to 2 hashtags.

### Post 4 · Mon 11 Jan · carousel (8 slides, PDF)

The employer and its industry stay out; the platform is “a B2B platform” and its users are “client firms”.

**Slides**

1. We deleted the polling fallback on purpose.
2. Why: polling meant either exposing internal endpoints to outside firms, or taking their poll traffic on the main app. Neither was acceptable. So: push only.
3. What push-only quietly removes: self-correction. With polling, a wrong state fixes itself on the next read. Without polling, there is no next read.
4. The failure: two events for the same case arrive out of order. The client’s copy moves backwards. No error anywhere. A wrong stage looks exactly like a right one.
5. The fix: every case carries a sequence number, and every event ships the sequence it was emitted at.
6. The receiver compares and drops anything older than what it holds. A late or duplicated delivery cannot move a case backwards.
7. The ordering guarantee lives in the payload, not the transport. So the sending side stays stateless: no queue, no broker, no per-client delivery state.
8. If you remove the fallback, the guarantee has to move somewhere. It doesn’t evaporate.

**Post text**

> Most webhook integrations have a quiet safety net: if a client misses an event, they can poll for the truth.
>
> We removed ours on purpose, and it changed where correctness had to live.
>
> The slides show the failure push-only creates (it throws no error) and the one-integer fix.
>
> It has never gone wrong in production, and that’s because we designed for it, not because we got lucky.
>
> If you send webhooks to clients: do you rely on delivery order, or does the payload carry it?
>
> \#webhooks #systemdesign

### Post 5 · Wed 13 Jan · text

Built from Ahmed’s earlier rollback post, rewritten without the arrow list.

> Before any deploy gets a “go” from me, it has to answer one question: how do we undo this quickly and safely?
>
> “We roll forward and hope” isn’t an answer. It’s a bet.
>
> The plans I trust have the rollback written before the launch. A feature flag around the new path, so turning it off is a toggle, not a deploy. Migrations that only add, or can be reversed, never a destructive change in one shot. The old code path still callable for a full release cycle. A rollback command someone has actually run, not a Slack thread written in a panic. And one person on call who knows what to watch the moment it goes live.
>
> Shipping forward is the easy part. Anyone can do it.
>
> The question I’d ask any team, including mine: if this release went wrong at 2 a.m., who would undo it, and how long would it take?

**Open question for Ahmed:** a real moment when a rollback plan saved a release, or when its absence hurt, would make this much stronger. Add one sentence if you have one you can share.

### Post 6 · Fri 15 Jan · vertical video, 45 to 55 s (optional)

| Time | On screen | Voice / caption |
| --- | --- | --- |
| 0–4 s | A case card jumping from stage 4 back to stage 2 | This case just moved backwards, and nothing threw an error. |
| 4–14 s | Two webhook envelopes arriving in the wrong order | Two events for the same case arrived out of order. |
| 14–24 s | Crossed-out “poll” arrow | With polling, the next read would fix it. We removed polling on purpose, so there is no next read. |
| 24–38 s | Envelopes now stamped #7 and #8; #7 bounces off | Every event carries a sequence number. The receiver drops anything older than what it has. |
| 38–50 s | Text: the guarantee moved into the payload | The ordering lives in the payload, so the sender needs no queue and no broker. |

## Hooks and weeks 3 to 4

A hook is the first one or two lines, the only part shown before “see more”. It has to make a senior engineer curious and a junior feel they’ll learn something. Five patterns, each with a hook built on facts Ahmed has already published:

| Pattern | Hook |
| --- | --- |
| The bug, stated plainly | Two people won the same car. |
| A wrong assumption | Real-time doesn’t mean events arrive in order. |
| A decision against the obvious | The obvious fix was a lock. We didn’t use one. |
| A removed safety net | We deleted the polling fallback on purpose. |
| A rule from experience | If you remove the fallback, the guarantee has to move somewhere. |

Patterns to avoid: “Unpopular opinion:”, “Most engineers get this wrong”, numbered listicles (“7 things…”), and any hook with a number Ahmed didn’t state.

**Weeks 3 and 4 need Ahmed’s own details.** Each idea below is a gap the plan can’t fill without inventing. One or two sentences from him per idea is enough to draft it.

| Week | Post | What’s needed from Ahmed |
| --- | --- | --- |
| 3 · Mon | Carousel: same request twice, one result (idempotency keys, for juniors) | Nothing; can be drafted now as a lesson |
| 3 · Wed | Text: a multi-tenant mistake | A real case of data or config leaking between tenants, or one he prevented, and how |
| 4 · Mon | Carousel: my review checklist for real-time code | The 5 or 6 things he actually checks in review |
| 4 · Wed | Text: when a lock is the wrong fix | Beyond the auction, one more place he chose an atomic operation or a constraint over a lock |
| Later | A multi-LLM gateway in production: what happens when a provider fails | What he can share without employer details: fallback order, timeouts, how failures show to users |
| Later | Laravel queues: the retry that charged twice (if this happened) | Only if he has a real story like this |

## Engagement routine, stop list and targets

**Daily, 15 to 25 minutes**

- 3 to 5 comments on posts by senior engineers, engineering managers and CTOs, weighted toward Dubai and the wider Gulf. Each comment adds something: a case, a counterpoint or a precise question, in 2 to 4 sentences. No “Great post”.
- 1 or 2 comments on posts by Egyptian developers, so the existing audience sees him too.
- On posting days: comment for 15 minutes before posting, then stay for 60 to 90 minutes after and reply to every comment with something that moves the thread on, often a follow-up question.
- Reply in Arabic when the commenter writes in Arabic.

**Stop doing**

- The arrow-list template and the “What’s your…? 👇” ending
- Four-hashtag footers (0 to 2 now)
- Generic career posts (burnout, “say no”, remote work) with no story of his own behind them
- Links in the post body
- Long text-only posts for stories that would work better as slides
- Anything that reads as job hunting

**Targets for the first 8 weeks** (4 Jan to 28 Feb). These are direction-setting goals, not forecasts; the three models gave ranges from 600 to 1,500 impressions per post.

| Measure | Now | Week 8 target |
| --- | --- | --- |
| Median impressions per post | about 200 | 800 or more |
| Engagement rate (reactions + comments + reposts ÷ impressions) | 0.38% | 1.5% or more |
| Median comments per post | 0 | 3 or more |
| Saves on carousels | not tracked | 10 or more per carousel |
| Posts published | 0 in 3 months | 16 to 20 |
| Profile views or messages from senior engineers, hiring managers or CTOs | not tracked | at least 2 to 3 |

Follower count isn’t a target; it grows anyway. Review the numbers after week 4 and change only one thing at a time (format, time or topic).

## Sources

Research read on 21 Dec 2026. Figures from industry studies vary widely; the plan uses them for direction, not as guarantees.

- Format engagement benchmarks, documents highest: [Socialinsider 2026 LinkedIn benchmarks](https://www.socialinsider.io/blog/linkedin-content-study/)
- Carousels vs video vs text on personal profiles: [Buffer, how to increase LinkedIn followers](https://buffer.com/resources/how-to-increase-linkedin-followers/)
- Reach down for active creators, 2 to 4 posts a week, topic fingerprinting: [Richard van der Blom on Creator Science](https://podcast.creatorscience.com/richard-van-der-blom-2/)
- Dwell time, comment depth, first-hour test: [SocialPilot, LinkedIn algorithm 2026](https://www.socialpilot.co/es/blog/linkedin-algorithm), [eClincher guide](https://www.eclincher.com/articles/how-the-linkedin-algorithm-works-in-2026-a-guide-for-b2b-growth)
- Link penalty estimates (they disagree): [Neal Schaffer on the 18.8% figure](https://newsletter.nealschaffer.com/posts/linkedin-links-cost-you-18-8-reach), [MagicPost study of 866k posts](https://magicpost.in/studies/linkedin-link-penalty)
- Hashtags and reach: [upGrowth on the van der Blom data](https://upgrowth.in/?p=50825)
- Large accounts see lower engagement per follower: [AccuraCast](https://www.accuracast.com/news/b2b/linkedin-influencers-engagement/)
- Substantive comments matter: [Inc.](https://www.inc.com/joel-schwartzberg/the-linkedin-advice-youve-been-hearing-might-be-wrong/91341128)
- Vertical video, 30 to 90 s, subtitles: [Visla, LinkedIn video in 2026](https://www.visla.us/blog/guides/linkedin-video-in-2026-whats-working-and-how-to-make-it/)
- Ahmed’s own numbers: LinkedIn creator analytics and audience analytics, read 21 Dec 2026
- Strategy votes: ChatGPT (temporary chat) and Grok (private chat) given the same brief on 21 Dec 2026; Claude’s answer written before reading theirs. Detail from the models that wasn’t a real fact (for example “40 lines” and “a week on sub-200 ms”) was dropped.
