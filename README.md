# W2 Link Maker — start here

This is a standalone rebuild/upgrade of the "Link Maker" tool at
links.w2taps.com, as a proper phone app instead of a website — plus two
new features: a Menu Maker, and a Leads Generator. It's a completely
separate system from the NFC card manager (different folder, different
server, different apps) — it doesn't touch your real links.w2taps.com
site or its data at all.

There are three pieces, all in the folders next to this one:

1. **w2-link-maker** (this folder) — the server. Runs on a laptop or is
   hosted online. Stores everything and does the website-scraping.
2. **W2LinkMaker-Android** — the phone app for Android.
3. **W2LinkMaker-iOS** — the same thing for iPhone.

## The idea in one paragraph

Paste a business's website into the app, and it reads the page and pulls
out their name, logo, contact details, socials, and photos automatically
— you fill in anything it missed, then hit Publish to get a live
Linktree-style "tap tree" page for them. The Menu Maker builds a simple
menu (dish, description, price, category, photo) that links off that
same page. The Leads Generator goes the other way: instead of one
business you already know about, you give it an area and it finds real
businesses there and pulls together whatever contact email they've
already made public — so you can build a list of people worth reaching
out to.

## Part 1 — try it on your own laptop first (5 minutes, no install)

1. You need [Node.js](https://nodejs.org) installed (download the "LTS"
   version, click through the installer with defaults).
2. Open this folder in a terminal — zero extra packages to install:
   ```
   node server.js
   ```
3. It will print something like:
   ```
   Created your staff login:
     email/username: staff
     password: xHmTAgIk
   ```
   **Write that password down** — it's only shown once. If you lose it,
   delete `data.json` in this folder and restart the server for a fresh
   one (this also wipes all data, so only do that before adding real
   profiles).
4. Note the address it prints (`http://localhost:3001` by default) —
   that's what you'll type into the phone app's Settings tab.

## Part 2 — put it online so it works from anywhere, not just your laptop

Same free path as the NFC system — **Render**, no credit card needed:

1. Make a free [github.com](https://github.com) account if you don't
   have one.
2. Click **+** → **New repository**, name it e.g. `w2-link-maker`, leave
   it Public, click **Create repository**.
3. Click **uploading an existing file**, drag in every file from this
   folder (`server.js`, `package.json`, this `README.md` — you can skip
   `data.json`, Render creates a fresh one). Click **Commit changes**.
4. Go to [render.com](https://render.com), sign up free (using GitHub
   sign-in is easiest).
5. **New +** → **Web Service** → connect the repo you just made.
6. Leave the defaults (`npm install` build, `npm start` start). Click
   **Create Web Service** and wait a minute or two.
7. You get a permanent address like
   `https://w2-link-maker.onrender.com` — that's what goes in the app's
   Settings tab from now on. The staff password is printed in Render's
   **Logs** tab the first time it starts.

Render's free tier sleeps after 15 minutes idle and takes ~30 seconds to
wake up on the next request — fine for occasional use; the $7/mo paid
tier keeps it always-on if that becomes annoying.

## Part 3 — building the phone apps

Both apps are plain source code (no App Store account needed to build
and run them on your own device) and follow exactly the same build
process as the NFC Tools+ apps, if you've already been through that:

**iOS (W2LinkMaker-iOS folder):** open the folder in Xcode, select your
iPhone or a simulator as the run target, hit Run. If you hit signing
errors, it's the same fix as before — Signing & Capabilities tab, pick
your Apple ID as the Team. This app doesn't use NFC at all, so none of
the NFC entitlement issues apply here — it's a plain networking + photo
picker app, which free personal Apple ID accounts can always run and
sign without restriction.

**Android (W2LinkMaker-Android folder):** open the folder in Android
Studio, let it sync Gradle, plug in an Android phone (or use an
emulator), hit Run.

Once installed, open the app's **Settings** tab, enter the server
address from Part 1 or 2, and your staff email/password. Everything
else happens from the app.

## Part 4 — day-to-day use

### Turning a website into a profile (the "Link Maker" / tap tree feature)

**New Profile** tab → paste the business's website → **Generate
Profile**. The app reads the page (title, meta description, Open Graph
tags, structured data if the site has it, `tel:`/`mailto:` links, social
links, and photos) and fills in as much as it can find. Review and edit
anything, then in the editor's **Publish** section hit **Publish** to
get a live link like `https://your-server/p/business-name`. That link is
the "tap tree" — logo, links, socials, photos, hours, all on one page,
exactly like the original Link Maker tool made.

This only works well on ordinary websites. Sites built entirely as a
single JavaScript app (no real HTML content until the page runs
scripts) won't scrape well, since this reads the page as sent by the
server rather than running it in a browser — same honest limitation the
original tool has with those sites. You can still fill everything in by
hand in that case ("Start with a blank profile instead").

### Images: paste a URL, or upload one

Every image field (logo, backdrop, photos, menu item photos) has both
options — paste a link, or tap Upload to pick a photo straight from your
phone's library. That's the phone equivalent of drag-and-drop, since a
phone doesn't have a file system to drag from the way a laptop does.

### Menu Maker

**Menu Maker** tab → pick a profile → add items (name, description,
price, category, optional photo). Save, and it appears as a **View
Menu** button on that business's published tap tree page automatically.

### Leads Generator

**Leads** tab → enter an area (a town, city, or postcode) and optionally
a category (e.g. "cafe", "salon", "solicitor") → **Find Leads**. This
can take up to a minute, since it visits real business websites one by
one — that's expected, not stuck.

How it actually works, plainly: business discovery uses OpenStreetMap
(free, public map data — no API key, no cost), so results depend on how
complete that data is for the area you search (very good in most UK
towns and cities, patchier in rural spots). For each business found with
a website, the app reads that site's homepage plus a couple of likely
Contact/About/Team pages and collects any email addresses published
there, labelling generic ones ("info@", "contact@") as **General
inquiries** and named ones near words like "Owner", "Founder", or
"Director" as **Likely decision-maker**, so you can see at a glance
which is worth reaching out to first.

**What this can't do, and no honest tool can:** it cannot find a private
personal inbox that a business hasn't published anywhere. If a business
has no website, or their website has no email on it, you'll see their
name, address, and phone (when the map data has it) but no email — that
is a genuine gap in what's public, not a missed result.

Each search is saved so you can come back to it, and **Export CSV**
copies a spreadsheet-ready list (name, address, phone, website, tier,
best email, all emails found, status, notes, socials) to your clipboard
— paste it into Notes, Sheets, Excel, or your CRM.

**On iPhone, Leads is a small pipeline, not just a one-off list:**

- Every lead is automatically tagged **Hot** (a real email tied to a
  named person), **Warm** (some contact info, but weaker — a general
  inbox, a guessed email, or just a phone number), or **Cold** (nothing
  found) — filter results down to just Hot leads with one tap.
- Open a lead to set its **status** (New / Contacted / Interested /
  Converted / Not Interested) and add **notes** — saved on the server, so
  it's there next time you or a colleague opens the same search.
- **Draft Outreach Email** opens a real, editable email pre-filled with a
  starter pitch and the lead's best email address — nothing sends until
  you tap Send yourself.
- **Convert to Profile** takes everything found for that lead (name,
  phone, address, website, logo, socials) and creates a new tap-tree
  profile from it — closing the loop from "found a business" to "they're
  a customer" in one tap.
- **Re-check Website** re-reads a lead's site if you've corrected its
  website URL or think it might have changed since the search ran.
- **Add a Lead by Hand** covers businesses the area search missed — type
  in what you know, and it'll still try reading their website for a
  public email if you give it one.
- Nothing sends or duplicates by accident: once you actually send an
  outreach email (not just open the draft), the app remembers the date
  and shows "Last emailed" on that lead — tapping Draft Outreach Email
  again asks you to confirm before sending a second one. Likewise,
  **Convert to Profile** only ever creates one profile per lead — after
  the first time, the button becomes **Open Existing Profile** instead
  of quietly making a duplicate.

(The Android app currently shows the same search results, tiers, and CSV
export, but not the status/notes/outreach/convert-to-profile pieces above
— those are iPhone-only for now.)

### Going a step further: real director names via Companies House (optional)

Being upfront about the actual limit here: no tool, including this one,
can pull a private email a business hasn't published somewhere. What this
can do beyond plain scraping is look up a business's real director names
from **Companies House** (UK government open company data — free, public,
no cost) and suggest a likely email built from their name and the
business's own domain (the same "firstname.lastname@" pattern commercial
tools like Hunter.io use) — clearly labelled **"Guessed for [Name] —
unverified"** so it's never mistaken for something actually found written
down. This only works for UK-registered limited companies — sole traders
and partnerships (a lot of small cafes, salons, etc.) have no Companies
House record, so this step simply finds nothing for those, which is
expected rather than a bug.

To turn this on:

1. Go to [developer-specs.company-information.service.gov.uk](https://developer-specs.company-information.service.gov.uk/),
   register a free account, and create an application to get an API key.
2. Set it as an environment variable when you run the server:
   ```
   COMPANIES_HOUSE_API_KEY=your-key-here node server.js
   ```
   On Render, add it under your Web Service's **Environment** tab instead
   (Key: `COMPANIES_HOUSE_API_KEY`, Value: your key).
3. That's it — the next Leads search includes guessed director emails
   wherever a match is found. Without a key set, this step is skipped
   entirely and everything else works exactly as before.

**Using this responsibly:** this is a tool for finding publicly-published
business contact details, not a substitute for following the law on
marketing emails. In the UK this means PECR and UK GDPR still apply to
whatever you send — broadly, unsolicited marketing to a named individual
generally needs a lawful basis (legitimate interest is often applicable
for relevant B2B outreach) and every email must offer a clear way to opt
out. This isn't legal advice — if you're unsure, it's worth a quick
check with whoever handles compliance for W2 Collective before running
a big outreach campaign off an exported list.

## FAQ

**Does this touch the real links.w2taps.com site or its data?**
No. This is a completely separate server and separate database
(`data.json` in this folder) — nothing here reads from or writes to the
real Supabase project behind links.w2taps.com.

**Can I add more staff logins?**
Not from the app yet — the server creates one `staff` login on first
run. If you need more, it's a small addition to `server.js`'s user list;
ask for that as a follow-up if you'd like it built.

**Is this secure enough?**
Built for a small internal tool, not a bank. Passwords are properly
hashed and auth tokens are required on every request. For real use, put
it behind HTTPS (Render does this automatically) and use a strong staff
password.

**What if the Leads search comes back empty?**
Try a wider radius or drop the category filter — OpenStreetMap's
business coverage varies a lot by area, and a very specific category in
a small radius can genuinely have zero matches.
