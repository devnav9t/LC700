<div align="center">

# LC750 Tracker

**A zero-dependency, CSV-backed LeetCode progress tracker with a curated 750-problem plan, powerful filtering, multi-sort and analytics.**
**It curates the list of questions provided by liquidslr's [repo](https://github.com/liquidslr/leetcode-company-wise-problems) as on 15/12/2026**

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![Storage](https://img.shields.io/badge/storage-CSV-blue)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

[Features](#features) •
[Quick Start](#quick-start) •
[Phone & PWA](#use-it-from-your-phone-lan--pwa) •
[The LC750 Plan](#the-lc750-plan) •
[Data Model](#data-model) •
[API](#api) •
[Configuration](#configuration)

</div>

---

## Features

### Problems view
- **Free / Paid lists** – ~3,400 problems; the paid ones live in their own list (the `Paid` column of the CSV is read-only data).
- **LC750 plan** – one click shows the curated 750 in plan order; filter by **wave** or **pattern family**.
- **Rich filters** – full-text search (title, notes, topics, companies), difficulty, done / revisit / notes status, completion date range (with *Today / 7d / 30d / 90d* shortcuts), acceptance rate, company count and topic count.
- **Topic & company pickers** – tri-state selection (*include → exclude → clear*) with **match any / match all** modes.
- **Multi-column sorting** – click a header to sort, **Shift+click** to stack sorts, reorder or reverse them from the sort chips.
- **Quick actions** – mark done, flag for revisit, add notes, and a **Random unsolved** picker.
- **Pattern info** – expand a row to see its primary / secondary patterns.
- **Persistent UI state** – filters, sorting and page size are remembered in `localStorage`.

- **Practice sets** – LC350, LC250, LC150 and LC75 buttons sit beside LC750 (see [Practice sets](#practice-sets)).

### Tests view (interview simulations)
- **515 timed tests** from [`LC_Interview_Tests_515.json`](LC_Interview_Tests_515.json), each a set of questions with a per-question time limit (Easy 20 · Medium 35 · Hard 50 min).
- **Start test** unlocks its questions. **Start** on a question opens it on LeetCode and starts its countdown; every other question stays locked until that one is **marked done** or its **time runs out**.
- **Mark done** only becomes available **5 minutes** after starting a question. This is enforced by the server.
- A question that runs past its limit is recorded as **timed out**, even if the browser was closed meanwhile.
- **Every attempt is recorded** in the same JSON file (an `attempts` array on each test) and shown under *Past attempts* on that test's screen, with per-question outcome and time spent.

### Analytics view
- KPIs such as **current streak**, **best streak** and **active days**
- **Progress per LC750 wave**
- **Activity heatmap** of completed problems
- **Cumulative progress** over time with selectable ranges
- **Per-topic** and **per-company** breakdowns (total / solved / remaining / completion %)
- **Revisit queue** and **recently completed** list

### Under the hood
- **CSV is the single source of truth** – no database, no lock-in.
- **Live reload** – edits made to the CSVs in Excel or an editor are picked up automatically (or use **Reload CSV**).
- **Safe writes** – atomic temp-file + rename, one-time `.bak` backup per session, and BOM / CRLF preservation.
- **Zero dependencies** – just Node's standard library.

---

## Quick Start

**Prerequisite:** [Node.js](https://nodejs.org) (v18 or newer recommended)

```bash
git clone https://github.com/<your-username>/LC750.git
cd LC750
npm start
```

Then open **http://localhost:3000**.

**One-click launchers** (check for Node, start the server and open your browser):

| OS            | Command                                  |
| ------------- | ---------------------------------------- |
| Windows       | double-click [`start.bat`](start.bat)    |
| Linux / macOS | `./start.sh` (run `chmod +x start.sh` once if needed) |

Both accept the same flags: `--lan` (reachable from your phone) and `--https` (see below).

---

## Use it from your phone (LAN + PWA)

By default the server only listens on your own computer. To use it from an iPhone, iPad or Android device on the **same Wi-Fi**:

```bash
./start.sh --lan        # Linux / macOS
start.bat --lan         # Windows
npm run lan             # any OS
```

The console prints the addresses to open, for example `http://192.168.1.8:3000`. Open that on your phone. Your progress is stored on the computer, so every device sees the same data. When you switch back to the app it refreshes itself.

If the page doesn't load, the usual cause is the computer's firewall: allow Node.js on **private** networks (Windows prompts the first time; on macOS allow incoming connections for `node`; on Linux open the port, e.g. `sudo ufw allow 3000/tcp`).

### Install it as an app (PWA)

The app ships a manifest, icons and a service worker, so it can be added to the home screen and opens full screen, like a native app.

| Device | How |
| ------ | --- |
| **iPhone / iPad** (Safari) | Share button → **Add to Home Screen**. Works over plain `http`. |
| **Android** (Chrome) | Needs **HTTPS** to show *Install app*. Over plain `http` you can still use *Add to Home screen* (a shortcut that opens in the browser). |

Browsers only run service workers (offline support, installability) on **HTTPS** or `localhost`. Over plain `http` on a LAN address the site works fully, but it can't be installed as a true app on Android and has no offline cache.

### HTTPS (for installing on Android, and offline support)

```bash
npm run cert         # creates certs/cert.pem + certs/key.pem for localhost and your LAN IPs
npm run lan:https    # or: ./start.sh --lan --https
```

- With [`mkcert`](https://github.com/FiloSottile/mkcert) installed, the certificate is signed by a local CA. Copy the CA file printed by `npm run cert` (`rootCA.pem`) to your phone and trust it:
  - **iPhone:** AirDrop/email the file, open it, install the profile in *Settings → General → VPN & Device Management*, then enable it in *Settings → General → About → Certificate Trust Settings*.
  - **Android:** *Settings → Security → Encryption & credentials → Install a certificate → CA certificate*.
- Without `mkcert` the script falls back to a self-signed certificate via `openssl`. Browsers will warn about it, and Android Chrome may refuse to install the app.
- If your computer's IP address changes (new Wi-Fi, DHCP), run `npm run cert` again.
- `certs/` is git-ignored. Never share the `rootCA-key.pem` that mkcert keeps on your computer.

### Offline behaviour

With the service worker active, the app opens instantly and, if the server is switched off, still shows the last data it loaded, with a red banner. **Nothing can be saved while it is unreachable** (marking done, notes and test attempts all need the server), so start the server before you start a test.

### Security

The tracker has no login, so `--lan` is meant for a **home or trusted network only**:

- Only clients on private addresses (`192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`, link-local, Tailscale `100.64.x.x`) are served; anything else gets a 403.
- Requests with an unexpected `Host` header are rejected (this blocks DNS-rebinding attacks). If you reach the server through a custom name, add it to `ALLOWED_HOSTS` (comma separated).
- Writes from another website's page are rejected (`Origin` must match).
- Anyone on the same network **can** read and change your progress, so don't use `--lan` on public Wi-Fi.

---

## The LC750 Plan

The **LC750** button in the top bar shows the curated study plan from [`Question_Bank_750_Ordered_5_Waves.csv`](Question_Bank_750_Ordered_5_Waves.csv), in plan order.

| Difficulty | Count |
| ---------- | :---: |
| Easy       |  200  |
| Medium     |  400  |
| Hard       |  150  |
| **Total**  | **750** |

The plan is split into 5 waves, each with an ordered list of pattern families:

| Wave | Name                                      | Problems |
| :--: | ----------------------------------------- | :------: |
| 1    | Easy foundations                          | 80       |
| 2    | Easy consolidation + introductory Medium  | 220      |
| 3    | Focused Medium practice                   | 150      |
| 4    | Medium consolidation + first Hard problems | 150     |
| 5    | Remaining Medium + Hard integration       | 150      |

The plan file is **read-only** and only supplies the ordering (`Question Order`, `Wave`, `Wave Plan`, `Pattern Order`, `Pattern Family`), matched to the main CSV by `Link`. All your progress is stored in `unique_questions.csv`. All plan problems are free; paid problems are kept in their own list.

---

## Practice sets

Smaller sets that sit beside the LC750 plan. LC750 stays the primary plan; these are separate sets with their own progress, analytics scope and default (CSV) order. They have no waves or pattern ordering.

| Set   | Easy | Medium | Hard | Total |
| ----- | :--: | :----: | :--: | :---: |
| LC350 | 100  |  175   |  75  |  350  |
| LC250 |  75  |  125   |  50  |  250  |
| LC150 |  35  |   70   |  45  |  150  |
| LC75  |  20  |   40   |  15  |   75  |

- **Free problems only.** Paid problems never appear in a set.
- **About 45% of each set comes from LC750**, the rest from free problems outside LC750.
- **No two sets share a problem.** Problems are interleaved across primary patterns (higher company count first within a pattern) and dealt out in proportion to set size, so each set gets a broad spread of patterns instead of one set taking all the best problems.
- Sets are defined in [`Problem_Sets.json`](Problem_Sets.json) (lists of problem links, read-only) and are produced by `node scripts/build_sets.js`. The script is deterministic and fails if any rule above is broken. Re-run it if you change the main CSV or the LC750 plan.

Click a set's button to view it (click again to clear), or pick it as a scope in **Analytics**.

---

## Data Model

All data and progress live in [`unique_questions.csv`](unique_questions.csv).

| Column               | Type            | Editable | Description                                  |
| -------------------- | --------------- | :------: | -------------------------------------------- |
| `Difficulty`         | `EASY` / `MEDIUM` / `HARD` |    ✗    | Problem difficulty                           |
| `Title`              | text            |    ✗     | Problem title                                |
| `Acceptance Rate`    | decimal         |    ✗     | Acceptance rate as stored in the CSV         |
| `Link`               | URL             |    ✗     | LeetCode URL (**unique key**)                |
| `Topics`             | comma list      |    ✗     | Topic tags                                   |
| `Companies`          | comma list      |    ✗     | Companies that ask the problem               |
| `Company Count`      | integer         |    ✗     | Number of companies                          |
| `Paid`               | `Yes` / `No`    |    ✗     | Paywall status; `Yes` rows form the Paid list |
| `Done`               | `Yes` / empty   |    ✓     | Solved flag                                  |
| `Revisit`            | `Yes` / empty   |    ✓     | Flagged to review again                      |
| `Notes`              | text            |    ✓     | Free-form notes                              |
| `Completed At`       | `YYYY-MM-DD`    |    ✓     | Auto-filled with today's date when marking Done |
| `Primary Pattern`    | text            |    ✗     | Main pattern                                 |
| `Secondary Patterns` | `;`-separated   |    ✗     | Other patterns                               |

The tracker columns (`Done`, `Revisit`, `Notes`, `Completed At`) are appended automatically if they are missing.

---

## API

A tiny JSON API powers the UI.

| Method  | Endpoint        | Body                          | Description                       |
| ------- | --------------- | ----------------------------- | --------------------------------- |
| `GET`   | `/api/problems` | –                             | Returns `{ columns, rows, plan }` |
| `PATCH` | `/api/problem`  | `{ link, changes }`           | Update one problem                |
| `PATCH` | `/api/bulk`     | `{ links: [...], changes }`   | Apply the same changes to many    |

Editable columns are `Done`, `Revisit`, `Notes` and `Completed At`.

**Example**

```bash
curl -X PATCH http://localhost:3000/api/problem \
  -H "Content-Type: application/json" \
  -d '{"link":"https://leetcode.com/problems/two-sum","changes":{"Done":"Yes"}}'
```

---

## Configuration

| Variable    | Default                                    | Description                         |
| ----------- | ------------------------------------------ | ----------------------------------- |
| `PORT`      | `3000`                                     | Port the server listens on          |
| `CSV_PATH`  | `./unique_questions.csv`                   | Path to the main CSV (progress)     |
| `PLAN_PATH` | `./Question_Bank_750_Ordered_5_Waves.csv`  | Path to the LC750 plan CSV          |
| `SETS_PATH` | `./Problem_Sets.json`                      | Path to the practice sets JSON      |
| `LAN`       | off                                        | `1` = listen on all interfaces (same as `--lan`) |
| `HOST`      | `127.0.0.1` (`0.0.0.0` with `--lan`)       | Address to bind to                  |
| `HTTPS`     | off                                        | `1` = serve HTTPS (same as `--https`) |
| `HTTPS_CERT` / `HTTPS_KEY` | `./certs/cert.pem` / `./certs/key.pem` | Certificate and key for HTTPS |
| `ALLOWED_HOSTS` | –                                      | Extra `Host` names to accept when exposed (comma separated) |

```powershell
# PowerShell
$env:PORT = 4000; $env:CSV_PATH = "D:\data\my_questions.csv"; npm start
```

```bash
# macOS / Linux
PORT=4000 CSV_PATH=~/my_questions.csv npm start
```

Without `--lan` the server binds to `127.0.0.1` only, so it is not exposed to your network.

---

## Project Structure

```text
LC750/
├── public/
│   ├── index.html          # UI markup
│   ├── app.js              # Filtering, sorting, analytics, rendering
│   ├── style.css           # Styling (responsive, touch friendly)
│   ├── manifest.webmanifest, sw.js, icons/   # PWA
├── server.js                                  # HTTP server + CSV read/write layer
├── unique_questions.csv                       # All problems & your progress
├── Question_Bank_750_Ordered_5_Waves.csv      # LC750 plan (read-only ordering)
├── LC_Interview_Tests_515.json                # Interview tests + recorded attempts
├── Problem_Sets.json                          # LC350 / LC250 / LC150 / LC75 (read-only)
├── scripts/build_sets.js                      # Regenerates Problem_Sets.json
├── scripts/build_icons.js                     # Regenerates the PWA icons
├── scripts/make_cert.js                       # Creates certs/ for --https
├── package.json
├── start.bat                                  # Windows launcher
└── start.sh                                   # Linux / macOS launcher
```

---

## Backups

On the first save of each session, the server copies the CSV to `unique_questions.csv.bak`. Consider keeping the repository under version control (or a separate private copy) to preserve your progress history.

---

## License

Released under the [MIT License](package.json).
