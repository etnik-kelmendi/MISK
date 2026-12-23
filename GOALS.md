# MISK — Goals and Loop Protocol

MISK is a marketplace for home and garden services. Customers book a verified pro for a one-off job at a
fixed, upfront price. Pros (craftsmen and gardeners) apply, get approved, and accept nearby jobs. The MISK
team runs the marketplace from a web control panel. The product reference is `docs/product-demo.html`.

This file is the work queue. Work only on goals whose status in `PROGRESS.md` is `open`, in order.

## Phase 1 success criteria

Phase 1 ("launch in one city", from the demo's roadmap) is done when all of these hold:

1. A customer can sign in with a phone code, pick a service and size, enter an address in a served
   postcode, choose a slot that really has a free pro, pay by card (held, not taken), and follow the job.
2. The job is offered to the best-rated free pro who covers that postcode. The pro has 15 minutes to
   accept; on decline or timeout it moves to the next pro automatically.
3. The pro walks the job through accepted → on the way → working → done, with photos. Done captures the
   held payment and transfers the pro's share to their Stripe account.
4. The pro can ask for extra work at a fixed price; nothing extra is charged unless the customer approves.
5. The customer rates the pro; ratings decide who is offered jobs first.
6. A person can apply as a pro in the app (trades, documents, travel distance, working days) and gets no
   job until an admin approves them.
7. Admins see bookings, revenue and ratings, approve pros, manage the catalogue, served postcodes and
   fees, and can reassign or cancel and refund a booking.
8. Every goal's tests pass: backend unit and API tests on a real PostgreSQL, web component tests, and a
   browser end-to-end test of the booking flow. Lint and type checks pass with zero warnings.
9. No secret is in the repository. Every unknown requirement is recorded in `QUESTIONS.md` with the
   default that was built, never guessed silently.

Later phases (monthly plans, native apps, chat, live location, growth) get their own goals after the
Phase 1 gate passes.

## Architecture

```mermaid
flowchart LR
    C["Customer web app<br/>phone, mobile-first"] --> API
    P["Pro web app<br/>phone, mobile-first"] --> API
    A["Admin control panel<br/>desktop browser"] --> API
    API["MISK API<br/>Fastify + TypeScript"] --> DB[("PostgreSQL")]
    API --> FS[("Upload storage<br/>photos and documents")]
    API <--> ST["Stripe Connect<br/>hold, capture, transfer"]
    API --> SMS["Twilio SMS<br/>sign-in codes, job offers"]
    W["Background workers<br/>offer timeouts, SMS outbox"] --> DB
```

## Booking lifecycle

```mermaid
stateDiagram-v2
    [*] --> awaiting_payment: customer books a slot
    awaiting_payment --> searching: card authorised (Stripe webhook)
    awaiting_payment --> cancelled: payment not completed in 30 min
    searching --> accepted: pro accepts the offer
    searching --> searching: decline or 15 min timeout, next pro
    searching --> unassigned: no eligible pro left
    unassigned --> searching: admin reassigns
    accepted --> on_the_way
    on_the_way --> working
    working --> completed: photos added, payment captured, pro paid
    searching --> cancelled: customer cancels (24 h+ before) or admin
    accepted --> cancelled: customer cancels (24 h+ before) or admin
    unassigned --> cancelled
    completed --> [*]
    cancelled --> [*]
```

## Referrals (D140)

Goal: "Give €10, get €10". Each customer has a personal link; a friend who signs up through it gets credit at once, and
the customer gets the same once that friend's first booking is charged. Credit comes off the next booking by itself.

Success criteria: the link opens a page that works before signing in and never says whose it is; signing up by email or
by phone both use the code; a code that does not work never stops a sign-up; the inviter is credited once per friend and
only after a charge; credit is never spent twice (two bookings at once), never takes the total below €0.50 or touches the
service fee, comes back when a booking is cancelled with nothing charged, and MISK pays it (the pro's share is
unchanged); the team sets the amount (€0 to €50, €0 off) with an activity log entry.

```mermaid
sequenceDiagram
    actor S as Sara (customer)
    actor F as Friend
    participant W as Web app
    participant A as API
    S->>W: Profile, Invite friends
    W->>A: GET /referrals
    A-->>W: link /r/CODE, credit, invitations
    S-->>F: shares the link
    F->>W: opens /r/CODE (code kept on the device)
    W->>A: GET /referral-links/CODE
    A-->>W: works, €10
    F->>W: signs up, chooses "I need help at home"
    W->>A: POST /account/role {referralCode}
    A->>A: referral + €10 welcome credit (same transaction)
    F->>W: books; Review & pay shows "MISK credit −€10"
    W->>A: POST /bookings
    A->>A: customer locked, credit worked out again
    Note over A: job done, charged 24 h later
    A->>A: €10 reward credit for Sara (with the charge)
    A-->>S: push + inbox: "Your friend had their first job done"
    S->>A: next booking uses the €10
```

## Gift cards (D141)

Goal: a gift card for a garden or cleaning service. The team issues it in Settings; whoever holds the code enters it on
Review & pay like a promo code, and it pays a fixed amount of one booking in its trade.

Success criteria: Admin and Finance (not Support) make a card with an amount of €5 to €500, a trade of the catalogue and
a last day within 3 years, with a code made by the server (GIFT-XXXX-XXXX) when left empty; the check and the booking
refuse a card for another trade (`promo_wrong_trade`) and book nothing; the first booking uses the card up for everyone,
two bookings at once never both use it, and a booking cancelled with nothing charged gives it back; the amount comes off
the job price only (at least €0.50 is still paid, what the booking cannot take is not kept), MISK pays it and the pro's
share is unchanged; referral credit still comes off after it; the receipt, price and side panel read "Gift card CODE".

```mermaid
flowchart LR
    F[Finance in Settings, Promo codes] -->|type Gift card, amount, trade, last day| A[API: POST /admin/settings/promo-codes]
    A -->|code empty: GIFT-XXXX-XXXX, retry on collision| D[(promo_codes kind gift_card, usage_limit 1)]
    C[Customer, Review and pay] -->|code| K[POST /promo-codes/check]
    K -->|every service in the card's trade?| T{trade}
    T -->|no| E[409 promo_wrong_trade]
    T -->|yes| P[Gift card line, lower total]
    P --> B[POST /bookings: card locked, checked again]
    B -->|used up for everyone| D
    B -->|cancelled with nothing charged| R[card given back]
```

## Buying gift cards (D142)

Goal: customers buy a gift card for a service in the app and give the code to someone; the money is taken at once, and
the card works only once it is paid.

Success criteria: Profile, Gift cards offers the active trades, €25, €50 and €100 or another amount of €5 to €500, an
optional name and a short message, and the same ways to pay as a booking (saved card, new card, wallet), with no service
fee; the server keeps the amount and texts within bounds; the card is turned off until the payment is confirmed (at once,
or by the webhook) and is turned on exactly once, also for a repeated webhook; a refused payment never turns it on, and a
purchase not paid within 30 minutes expires with its hold released; at most 5 purchases wait for payment per customer;
the page shows the code with Copy and Share, its trade, amount and last day (3 years), and lists the buyer's cards (only
theirs) with status and receipt; the buyer gets an inbox and push message; Settings lists bought cards with the buyer,
and Admin and Finance (not Support) refund an unused one through the gateway (code off, activity log), never a used one;
redeeming works as D141 with the pro's full share; the sale is not job revenue; the copy of your data lists the cards.

```mermaid
sequenceDiagram
    actor C as Customer
    participant W as Web app
    participant A as API
    participant S as Stripe
    C->>W: Profile, Gift cards: trade, amount, name, message, way to pay
    W->>A: POST /gift-cards
    A->>A: one transaction: buyer locked, limits, card made turned off, purchase pending
    A->>S: hold (idempotency key gift-card-ID)
    alt saved card, no bank step
        S-->>A: held
        A->>S: capture (purchase locked)
        A->>A: purchase paid, card on for 3 years, inbox + push
        A-->>W: card with its code
    else new card, wallet or 3-D Secure
        A-->>W: purchase pending, client secret
        W->>S: confirm in the browser
        S->>A: webhook hold_confirmed (signed, event kept once)
        A->>S: capture (purchase locked; a repeat finds it paid)
        A->>A: purchase paid, card on for 3 years, inbox + push
        W->>A: GET /gift-cards/ID until paid
        A-->>W: card with its code
    end
    Note over A: not paid in 30 minutes: expired, hold released, card never on
    C-->>C: copies or shares GIFT-XXXX-XXXX
## Smarter Book again (D143)

Goal: customers are reminded to book a service again when it is due, in the right season, and customers who book one
trade a lot are told about a monthly plan for it, without nagging and without claiming savings that are not there.

Success criteria: a service is suggested only when its repeat interval has passed (counted in market days), it is in
season in the market time zone, the customer has no open booking of it and no running plan of its trade, and the
service and trade are still on sale; at most two cards, most overdue first; Book again opens the booking flow with the
size and address of the last booking; "Not now" is kept on the server until the next completed booking of that service
or trade; the plan nudge needs three completed bookings of one trade in 90 days, no running plan of it and a published
plan, and names a saving only when the plan costs less than the customer paid a month; the team sets the interval and
season per service in the Catalogue with checks (7 to 365 days, both months or none); past bookings say "Usually every
N weeks" when the service has an interval.

```mermaid
flowchart TD
    Team["Control panel, Catalogue:<br/>repeat_days + season per service"] --> Svc[(services)]
    Done["Completed bookings"] --> Calc
    Svc --> Calc["GET /home: repeatSuggestions + planNudge"]
    Calc --> Rules{"Due, in season, no open booking,<br/>no running plan, still on sale?"}
    Rules -- yes --> Card["Home card: Time for Lawn mowing again?"]
    Rules -- no --> None["No card"]
    Done --> Often{"3+ bookings of one trade in 90 days,<br/>no running plan, published plan?"}
    Often -- yes --> Nudge["Home card: monthly plan<br/>(saving only if truly cheaper)"]
    Card -- Book again --> Flow["/book with size and address of the last booking"]
    Nudge -- See plans --> Plans["/plans"]
    Card -- Not now --> Dis[(repeat_dismissals)]
    Nudge -- Not now --> Dis
    Dis -. "hidden until the next completed booking" .-> Calc
```

## Gift card balance (D144)

Goal: a gift card keeps what a booking does not use, so a €100 card pays for several jobs.

Success criteria: each booking takes at most what is left (and the usual limits); the rest is shown and stays on the
card for anyone with the code; two bookings at once never spend the same euros; a cancellation with nothing charged
gives its part back; the team refunds only what is left; Review & pay, Settings and the buyer's list show the balance.

```mermaid
flowchart LR
    A["Card €100"] -->|"booking 1 takes €45.50"| B["€54.50 left"]
    B -->|"booking 2 takes €45.50"| C["€9 left"]
    C -->|"booking 3 takes €9"| D["Used up"]
    B -.->|"booking 1 cancelled, nothing charged"| A
    C -.->|"team refund"| R["€9 back to the buyer, card off"]
```

## Reports, bulk actions and saved views (D145)

Goal: the team sees which areas and services earn, whether customers return and how fast new pros start, and acts on
many bookings or pros at once.

Success criteria: reports match the Overview's revenue rules and are tested with exact amounts; bulk actions use the
one-row code for every row, report each skipped row with its reason and allow at most 50; saved views are personal,
limited and only keep known filters.

```mermaid
flowchart LR
    Pick["Pick rows"] --> Confirm["Confirm, optional note"] --> Bulk["POST …/bulk"]
    Bulk --> Each["Each row: the one-row action"]
    Each -->|ok| Done["Logged, told"]
    Each -->|refused| Skip["Skipped with its error code"]
    Done & Skip --> Result["1 of 2 done · B-1002 skipped: why"]
```

## VAT invoices (D146)

Goal: businesses and landlords download a proper VAT invoice for a paid booking.

Success criteria: no invoice until Settings has the company name, address and VAT number; an issued invoice never
changes; a refund after it gets a credit note; tips are left out; a gift card is a payment, not a discount; two
downloads at once issue one invoice.

```mermaid
flowchart TD
    R["Receipt: Download VAT invoice"] --> Lock["Lock the booking"]
    Lock --> Has{"Invoice issued?"}
    Has -->|no, paid| Issue["Issue INV-n, keep content as printed"]
    Has -->|no, not paid| No["not_invoiceable"]
    Has -->|yes| Ref{"Refunded and no credit note?"}
    Ref -->|yes| CN["Issue CN-n referring to INV-n"]
    Ref -->|no| PDF["PDF of what was issued"]
    Issue --> PDF
    CN --> PDF
```

## Sign in with Google or Apple (D147)

Goal: fewer people give up at sign-in.

Success criteria: off until each client ID is set; a token is accepted only with a valid signature, issuer, audience,
time and the one-time nonce of this browser; an existing account is joined only by an email both sides confirmed,
never a team account; tested against forged, foreign, expired and replayed tokens.

```mermaid
sequenceDiagram
    participant App
    participant API
    participant P as Google or Apple
    App->>API: POST /auth/social/nonce
    API-->>App: nonce + HttpOnly cookie
    App->>P: sign in with nonce
    P-->>App: ID token (RS256)
    App->>API: POST /auth/social/google {idToken} + cookie
    API->>API: keys, issuer, audience, expiry, nonce = cookie
    API-->>App: session, or choose customer or pro
```

## Arriving in N minutes (D148)

Goal: the customer sees how many minutes away the pro is.

Success criteria: shown only with a live position, never negative, "Arriving now" once due.

## Reports by date, Recent bookings, a booking's way to its problem (D149–D151)

Goals: (1) the team picks any first and last day for Reports, not only 1, 3, 6 or 12 months; (2) the Overview's
"Live bookings" is called "Recent bookings"; (3) a booking with a reported problem has a button that opens it.

Success criteria: a job finished on the last day counts and one finished the next day does not (market time zone);
a missing, reversed, future or longer-than-two-years range is refused with `invalid_report_range` by the API and
explained beside the fields before anything is requested; a preset clears the range and the range clears the preset;
the button is there only when the booking has a reported-problem conversation and the member may open Support, says
whether the problem is open or resolved and, with two reports, whose it is; tsc, eslint, the changed API and web tests
and the whole web suite pass on Node 24.

```mermaid
flowchart LR
    R["Reports page: presets or From–To + Apply"] -->|"?months= or ?from=&to="| API["GET /admin/overview/reports"]
    API --> P["resolvePeriod: market-day bounds, checks"] --> L["loadReports(period)"]
    P -->|"bad range"| E["400 invalid_report_range"]
    B["Booking drawer"] -->|"issueConversations[] (admin view)"| PL["Go to the problem"] --> S["Support, Reported issues /:id"]
```

## Users by name, team discounts, the service-area map, the control panel redesign (D152–D156)

Goals: (1) Users are listed by name A–Z; (2) the team can add a discount to a booking; (3) Service area shows a
real map that is easy to read and use; (4) the control panel is redesigned, with (5) a better Board View.

Success criteria: users sort A–Z with nameless people last, Z–A and newest first selectable and kept in the address,
paging stable; a discount lowers what the card is charged while held, or refunds the difference once taken, never
touches the pro's share, never goes below €0.50 paid, is refused after an invoice, cannot be applied twice and is
logged; the map shows every zone readably (no overlapping labels), opens a zone's form from its dot, sets a centre
by clicking, works at phone width and in dark mode; the redesign changes no behaviour, wording or accessible names,
leaves the customer and pro app untouched, meets AA contrast in both themes and has no sideways page scroll at
390 px; all API and web tests pass on Node 24, and the features are checked in a browser.

```mermaid
flowchart TD
    subgraph W1["Wave 1 (parallel agents)"]
        U["Sonnet: Users A–Z (D152)"]
        D["Opus: booking discount (D153)"]
        M["Sonnet: Leaflet map (D154)"]
    end
    W1 --> R1["Review, full API + web suites, browser 17/17"]
    R1 -->|"map labels overlapped"| M
    R1 --> W2["Wave 2, Opus: control panel system (D155) + Board View (D156)"]
    W2 --> R2["Review screenshots, column fade, full web suite, browser 34/34"]
    D -->|"POST /admin/bookings/:id/discount"| C{"payment"}
    C -->|"held"| CH["capture less"]
    C -->|"captured"| RF["partial refund"]
    C -->|"invoice issued / unpaid / cancelled"| NO["refused"]
```

## The owner's task list of 22 Dec: plans, email, applications, night mode, My week (D165–D177)

Goals, from a list of 13: (1) the light/dark switch is easy to find; (2) the pros offered follow the address; (3) My
Plan is not all green; (4) "Paid with" names the way to pay; (5) undoing a skip shows its countdown; (6) cancelling
mid-plan has a clear money rule; (7) an old email cannot be taken over after a change; (8) the email-change rule is
decided; (9) date fields have rounded corners; (10) pro applications reach the team; (11) night mode is updated;
(12) "Day off" works on the Week tab; (13) My week shows plan visits.

Success criteria: a round sun/moon button at the top right of both Profiles, with "Use device setting" once chosen;
the address check confirmed by tests; My Plan's green only on actions and state; "Visa •••• 4242", "Link" or
"SEPA •••• 3000" instead of a dash, also in the demo; "Undo until … · N d N h left", then a closed line with Undo
off; the cancel sheet says nothing already paid is refunded; a changed-away address refused to others for 30 days
in sign-up, email change and Google/Apple, and free again after; Admin and Operations emailed on each new or updated
application, a failed email never failing the pro; neutral dark surfaces with every text pair at WCAG AA and no
control disappearing; a day off taken and undone from the Week tab, with plan visits on it pointed to Availability;
a pro's own plan visits in My week, never counted as earnings; every string in en, de and sq; tsc, eslint and both
full suites pass on Node 24, and the screens are checked in the browser in light and dark.

```mermaid
flowchart TD
    L["Task list (13)"] --> Q["Owner's choices: 9 questions"]
    Q --> B["Backend"]
    Q --> W["Web"]
    B --> H["email_holds 30 days (D171)"]
    B --> A["Application alert to Admin + Operations (D174)"]
    B --> PM["Payment method fallback + demo plans (D168)"]
    W --> MP["My Plan calm + countdown (D167, D169, D170)"]
    W --> T["Profile sun/moon (D165)"]
    W --> N["Neutral night mode + category tints (D175)"]
    W --> DF["Rounded date fields (D173)"]
    W --> WK["My week: day off + own plan (D176, D177)"]
    H & A & PM & MP & T & N & DF & WK --> C{"tsc, eslint, full suites"}
    C -->|"fail"| F["Fix and rerun"] --> C
    C -->|"pass"| S["Browser screenshots, light + dark"]
    S -->|"glaring tiles, black pro controls in dark"| N
    S --> Done["Ready to push when asked"]
```

## Goals and dependencies

```mermaid
flowchart TD
    subgraph W1["Wave 1 — Foundations"]
        M01["M01 Goals, tracking, decisions"] --> M02["M02 API scaffold and test harness"]
        M02 --> M03["M03 Web scaffold and app shells"]
    end
    subgraph W2["Wave 2 — Marketplace core"]
        M04["M04 Sign-in: phone codes, admin passwords, roles"]
        M05["M05 Catalogue, served postcodes, fees"]
        M06["M06 Pro onboarding and approval"]
        M07["M07 Availability and booking"]
        M08["M08 Payments: Stripe hold, capture, payouts"]
        M09["M09 Dispatch with 15-minute offers"]
        M10["M10 Job progress, photos, extra work"]
        M11["M11 Ratings"]
    end
    subgraph W3["Wave 3 — Run the marketplace"]
        M12["M12 Admin overview and booking actions"]
        M13["M13 End-to-end, accessibility, deploy notes"]
    end
    M03 --> M04 --> M05 --> M06 --> M07 --> M08 --> M09 --> M10 --> M11 --> M12 --> M13
```

## The loop — run it for every goal

```mermaid
flowchart LR
    P["Plan<br/>read code, write the goal's<br/>checks in PROGRESS.md"] --> I["Implement<br/>smallest complete change"]
    I --> T["Test<br/>unit, API, component"]
    T --> R["Review<br/>lint, types, security,<br/>success criteria"]
    R -->|"a check fails"| I
    R -->|"all pass"| D["Record<br/>PROGRESS.md, DECISIONS.md,<br/>QUESTIONS.md, commit"]
```

1. **Plan.** Re-read the goal, the code it touches, and `QUESTIONS.md`. List the checks that prove it.
2. **Implement.** Production code only: validated input, translated error codes, no stubs or TODOs.
3. **Test.** Add tests for the behaviour and the failure paths. Run the whole suite, not just new tests.
4. **Review.** `npm run lint`, `npm run typecheck`/`build`, and `npm test` in each package must pass.
   Check access rules: every route says who may call it, and a user only ever sees their own data.
5. **Record.** Mark the goal in `PROGRESS.md`, log design choices in `DECISIONS.md`, park unknowns in
   `QUESTIONS.md` with the default built, then commit with the goal id in the message.

## Goal details

### M01 Goals, tracking, decisions
This file, `PROGRESS.md`, `DECISIONS.md`, `QUESTIONS.md`, `README.md`. Check: documents exist and agree.

### M02 API scaffold and test harness
Fastify app with strict validation, translated error codes, origin check on writes, `/health`, config
loaded and validated from the environment, migrations, embedded PostgreSQL for tests and local
development. Check: health and config tests pass on a real database.

### M03 Web scaffold and app shells
React + Vite + React Router app with three areas: customer (`/`), pro (`/pro`), admin (`/admin`).
Mobile-first customer and pro layouts, desktop admin layout, error boundary, API client. Check: lint,
build and component tests pass.

### M04 Sign-in
Customers and pros sign in with a 6-digit SMS code (rate-limited, hashed, expiring, attempt-limited) and
choose their role on first sign-in. Admins sign in with username and password; the first admin is
created from the command line. Sessions are random tokens in an HTTP-only cookie, stored hashed.
Check: API tests for every path, including lockouts and role guards.

### M05 Catalogue, served postcodes, fees
Admins manage categories, services (price, duration, size multipliers), served postcodes with
coordinates, the service fee and the pros' share. Customers read the active catalogue. Check: API and
page tests; prices stored as integer cents.

### M06 Pro onboarding and approval
Pros apply with trades, three documents (ID, trade certificate, liability insurance), home postcode,
travel distance and working days. Admins review documents and approve or reject. Only approved pros
are offered jobs. Check: upload limits and types enforced, documents readable only by the pro and admins.

### M07 Availability and booking
Slots every two hours from 08:00 to 18:00, for the next 6 days. A slot is free when an approved pro with
that trade covers the postcode, works that day, and has no overlapping job. Booking stores a price
snapshot. Check: availability and double-booking tests.

### M08 Payments
Stripe PaymentIntent with manual capture, saved for later off-session use. A signed webhook confirms the
hold. Pros onboard to Stripe Connect Express with weekly Friday payouts. Completion captures and transfers
the pro's share. Cancellation releases the hold. Check: gateway contract tests with a fake, webhook
signature tests.

### M09 Dispatch
Offer to the highest-rated eligible free pro, 15 minutes to accept, then the next one. With nobody left the
booking becomes unassigned for the admins. Check: ordering, timeout and race tests.

### M10 Job progress, photos, extra work
Pro moves the job through its steps, uploads completion photos, and can request extra work; the customer
approves (card charged on hold) or declines. Customer sees the live timeline. Check: transition rules.

### M11 Ratings
1–5 stars and tags after completion, once per booking. Average rating drives dispatch order.

### M12 Admin overview and booking actions
KPIs for today, 7 and 30 days, booking list with filters, reassign, cancel with refund.

### M13 End-to-end, accessibility, deploy notes
Playwright run of the whole booking flow against the real API with the fake payment gateway, axe checks
on every page, and a deployment section in the README.
