# Privacy

Lunch Feedback is built so that students never have to identify themselves.

## Students (survey users)

- **No accounts, no names, no email.** Nothing asks who you are.
- **What is stored:** your rating (1-5), whether you "didn't eat it", an optional short comment (200 characters max), the menu item it refers to, and the *day* it was submitted (no time of day).
- **Device cookie.** The first time you submit feedback, a random identifier is placed in an `HttpOnly`, `SameSite=Lax` cookie (`did`, one year). Only a SHA-256 hash of it is stored. It exists only so one device counts once per item per day and can change its answer. It is not shared with anyone, not used across sites, and not used to build a profile. Clearing cookies resets it.
- **IP addresses are never stored.** For rate limiting, the server computes a keyed hash of the IP using a salt that changes every day. The hash is held only in memory and disappears on restart.
- **Comment filtering.** Email addresses, phone numbers, links and @handles are removed from comments before saving, and strong profanity is masked. Staff can hide any comment. Students never see other students' comments.
- **No analytics, no ad trackers, no third-party scripts, fonts, or QR services.** The pages load only from the same origin (enforced by a strict Content-Security-Policy).

## Staff

- Staff accounts store an email address and a scrypt password hash. Sessions use an `HttpOnly`, `SameSite=Lax` cookie.
- Staff can see aggregated ratings, comments (not linked to any person), and can export CSV. Exports contain no device identifiers.

## Menu uploads and AI

- When AI parsing is enabled (`OPENAI_API_KEY` set), the uploaded menu file or its extracted text is sent to the OpenAI API to be converted into dated items, with `store: false` so OpenAI does not keep the response for later retrieval. Menus should not contain student data. Student feedback is never sent to the AI.
- Uploaded files are processed in memory and are not saved to disk; only the parsed items are stored.
- With `PARSER=mock` nothing leaves the server.

## Small groups

If very few students respond, a comment or rating may be guessable by the people who know them. Aim to publish only aggregates in reports, and consider requiring a minimum number of responses before sharing item-level results.

## Your deployment

The operator of a deployment is responsible for it (including legal duties such as FERPA/COPPA in your jurisdiction, and a data-retention policy). Delete the SQLite file to delete all data.
