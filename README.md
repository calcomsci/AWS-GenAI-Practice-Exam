# AWS Certified Generative AI Developer – Professional (AIP-C01) Practice Exam Simulator

A standalone, cross-device **75-question practice exam simulator** designed as the interactive companion to the [AWS AIP-C01 Master Study Guide](https://calcomsci.github.io/AWS-GenAI-Study-Guide-WIP/).

Works directly in any desktop or mobile browser (iPhone, Android, iPad, Mac, Windows, Linux) with optional **"Add to Home Screen"** offline PWA support.

## Features
- **75 Original Exam-Calibrated Questions** mapped to the official AIP-C01 5-domain blueprint:
  - **Domain 1:** Foundation Model Integration, Data Management & Compliance — 23 questions (31%)
  - **Domain 2:** Implementation & Integration — 20 questions (26%)
  - **Domain 3:** AI Safety, Security & Governance — 15 questions (20%)
  - **Domain 4:** Operational Efficiency & Optimization — 9 questions (12%)
  - **Domain 5:** Testing, Validation & Troubleshooting — 8 questions (11%)
- **Real Exam Question Formats:** Single-select, Multi-select (Select TWO / Select THREE), and Sequential Ordering (1 → 4 / 1 → 5).
- **Two Modes:**
  - **Timed Exam Mode:** All 75 questions, 180-minute countdown timer, pause/resume, flag-for-review, scaled 100–1000 scoring (750 passing threshold), and full post-exam 5-domain scorecard.
  - **Study & Drill Mode:** Instant answer check, full option-by-option ✅/❌ dissection, domain/format filtering, and direct references back to the Master Study Guide.
- **Built-in Distractor Strikethrough:** Cross out wrong options right in the UI to practice systematic answer elimination.
- **White & Black Reading Themes** matching the Master Study Guide.
- **Automatic Local Save:** Progress and attempt history persist in `localStorage` across refreshes.

## Running Locally
Because the app loads `data/questions.json` via `fetch`, run any static HTTP server:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

## Deploying on GitHub Pages
1. Create a new repository on GitHub (e.g. `AWS-GenAI-Practice-Exam`).
2. Push this repo's `main` branch to GitHub.
3. In **Settings → Pages**, set **Source** to **Deploy from a branch** (`main`, `/ (root)`).

> *Disclaimer: All 75 questions are original practice scenarios written for exam preparation and are not affiliated with or endorsed by Amazon Web Services.*
