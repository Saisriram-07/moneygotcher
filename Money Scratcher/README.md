# Money Gotcher — Graph-Based Money Muling Detection (RIFT 2026)

This project ("Money Gotcher") implements a server-side CSV ingestion and graph-based detection engine for money muling / financial crime patterns, with interactive visualization.

Architecture
- Node.js + Express server (`server.js`) parses CSVs and runs detection algorithms.
- Frontend is static assets in `public/` using Cytoscape for visualization.

Usage
1. Install dependencies: `npm install`
2. Start: `npm start` (listens on port 3000)
3. Open the public URL (e.g., `http://localhost:3000`) and upload the CSV file.

CSV requirements
- Must have exactly these columns in this order: `transaction_id,sender_id,receiver_id,amount,timestamp` with timestamps in `YYYY-MM-DD HH:MM:SS`.
- Rejects files > 10,000 rows.

Algorithms (summary)
- Graph construction: directed edges from sender → receiver, storing amount and timestamp.
- Cycle detection: depth-limited DFS to find directed cycles length 3–5.
- Smurfing: sliding 72-hour window counting unique senders→receiver (fan-in) and sender→unique receivers (fan-out) with threshold ≥10.
- Layered shell: find transaction chains ≥3 hops where intermediate nodes have 2–3 total transactions.

Suspicion scoring
- Deterministic additive scoring based on detected patterns and velocity metrics, normalized to 0–100.

Outputs
- Interactive graph visualization.
- Downloadable JSON matching the exact required structure under `/download/` after an analysis.

Limitations & Notes
- Payroll / merchant exclusion: provide comma-separated account IDs in the UI 'Exclude accounts' field to avoid false positives.
- Processing performance: algorithms are designed for up to 10k transactions and should complete within required time on common hardware.

Deployment
- Any Node host (Render, Heroku, Fly, etc.). Ensure `PORT` env var is set.
