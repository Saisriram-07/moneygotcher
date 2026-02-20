const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse');
const dayjs = require('dayjs');

// ensure uploads dir exists before multer uses it
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const upload = multer({ dest: UPLOAD_DIR });
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

function validateSchema(headers) {
  const expected = ['transaction_id','sender_id','receiver_id','amount','timestamp'];
  if (headers.length !== expected.length) return false;
  for (let i=0;i<expected.length;i++) if (headers[i].trim() !== expected[i]) return false;
  return true;
}

function parseCSVFile(filepath) {
  return new Promise((resolve, reject) => {
    const records = [];
    const parser = fs.createReadStream(filepath).pipe(parse({ columns: true, trim: true }));
    parser.on('error', err => reject(err));
    parser.on('data', row => records.push(row));
    parser.on('end', () => resolve(records));
  });
}

// Core processing
app.post('/upload', upload.single('file'), async (req, res) => {
  const start = Date.now();
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const stream = fs.createReadStream(req.file.path);
    // peek headers
    const headerPeek = await new Promise((resolve, reject) => {
      const r = fs.createReadStream(req.file.path, { encoding: 'utf8' });
      let acc = '';
      r.on('data', chunk => { acc += chunk; r.close(); });
      r.on('close', () => resolve(acc.split(/\r?\n/)[0].split(',')));
      r.on('error', reject);
    });
    if (!validateSchema(headerPeek)) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'CSV schema mismatch. Expected columns: transaction_id,sender_id,receiver_id,amount,timestamp' });
    }
    const rows = await parseCSVFile(req.file.path);
    // limit check
    if (rows.length > 10000) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Too many transactions (max 10000)' });
    }
    // normalize and validate rows
    const transactions = rows.map((r, idx) => {
      const t = {
        transaction_id: r.transaction_id,
        sender_id: r.sender_id,
        receiver_id: r.receiver_id,
        amount: parseFloat(r.amount),
        timestamp: dayjs(r.timestamp, 'YYYY-MM-DD HH:mm:ss')
      };
      if (!t.transaction_id || !t.sender_id || !t.receiver_id || !t.amount || !t.timestamp.isValid()) {
        throw new Error('Row validation failed at index ' + idx);
      }
      return t;
    });

    // Optional exclude list from body
    const exclude_list = Array.isArray(req.body.exclude) ? req.body.exclude : (req.body.exclude || '').split(',').map(s=>s.trim()).filter(Boolean);

    const result = processTransactions(transactions, exclude_list);
    result.summary.processing_time_seconds = (Date.now() - start)/1000;

    // store JSON for download
    const outPath = path.join(UPLOAD_DIR, `result_${Date.now()}.json`);
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2));

    // cleanup upload
    try { if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); } catch (e) { console.warn('cleanup failed', e.message); }

    res.json({ result, download_path: `/download/${path.basename(outPath)}` });

  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/download/:file', (req, res) => {
  const f = path.join(__dirname, 'uploads', req.params.file);
  if (!fs.existsSync(f)) return res.status(404).send('Not found');
  res.download(f);
});

// --- Graph & detection logic ---
function processTransactions(transactions, excludeList) {
  // Build directed adjacency lists and metadata
  const nodes = new Map();
  const outAdj = new Map();
  const inAdj = new Map();
  const edges = [];

  transactions.forEach(t => {
    const s = t.sender_id, r = t.receiver_id;
    if (!nodes.has(s)) nodes.set(s, { id: s, sent:0, recv:0 });
    if (!nodes.has(r)) nodes.set(r, { id: r, sent:0, recv:0 });
    nodes.get(s).sent++;
    nodes.get(r).recv++;
    edges.push({ from: s, to: r, amount: t.amount, timestamp: t.timestamp.toDate(), txid: t.transaction_id });
    if (!outAdj.has(s)) outAdj.set(s, []);
    if (!inAdj.has(r)) inAdj.set(r, []);
    outAdj.get(s).push({ to: r, amount: t.amount, timestamp: t.timestamp.toDate() });
    inAdj.get(r).push({ from: s, amount: t.amount, timestamp: t.timestamp.toDate() });
  });

  // Helper: exclude set
  const excludeSet = new Set(excludeList || []);

  // A: find directed cycles length 3-5
  const rings = [];
  const seenCycles = new Set();
  const nodesArr = Array.from(nodes.keys());

  function dfsCycle(start, current, depth, path, visited) {
    if (depth > 5) return;
    const neighbors = outAdj.get(current) || [];
    for (const e of neighbors) {
      const v = e.to;
      if (v === start && path.length >=3 && path.length <=5) {
        const cycle = [...path];
        const key = cycle.slice().sort().join('|');
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          rings.push({ type: 'cycle', members: cycle.slice(), pattern: `cycle_length_${cycle.length}`});
        }
      }
      if (!visited.has(v) && path.length < 5) {
        visited.add(v);
        path.push(v);
        dfsCycle(start, v, depth+1, path, visited);
        path.pop();
        visited.delete(v);
      }
    }
  }

  for (const n of nodesArr) {
    const visited = new Set([n]);
    dfsCycle(n, n, 1, [n], visited);
  }

  // B: Smurfing within 72-hour window
  const MS72 = 72 * 3600 * 1000;
  const smurfRings = [];

  // Fan-in: receivers
  for (const [recv, txs] of inAdj.entries()) {
    const times = txs.map(t=>({ from: t.from, ts: new Date(t.timestamp).getTime() })).sort((a,b)=>a.ts-b.ts);
    // sliding window to count unique senders
    let i=0;
    const uniq = new Map();
    for (let j=0;j<times.length;j++){
      uniq.set(times[j].from, (uniq.get(times[j].from)||0)+1);
      while (times[j].ts - times[i].ts > MS72) {
        const f = times[i].from; uniq.set(f, uniq.get(f)-1); if (uniq.get(f)===0) uniq.delete(f); i++;
      }
      if (uniq.size >= 10) {
        smurfRings.push({ type: 'fan_in', target: recv, members: Array.from(uniq.keys()) });
        break;
      }
    }
  }

  // Fan-out: senders
  for (const [send, txs] of outAdj.entries()) {
    const times = txs.map(t=>({ to: t.to, ts: new Date(t.timestamp).getTime() })).sort((a,b)=>a.ts-b.ts);
    let i=0; const uniq = new Map();
    for (let j=0;j<times.length;j++){
      uniq.set(times[j].to, (uniq.get(times[j].to)||0)+1);
      while (times[j].ts - times[i].ts > MS72) { const t0 = times[i].to; uniq.set(t0, uniq.get(t0)-1); if (uniq.get(t0)===0) uniq.delete(t0); i++; }
      if (uniq.size >= 10) { smurfRings.push({ type:'fan_out', source: send, members: Array.from(uniq.keys()) }); break; }
    }
  }

  // C: Layered shell networks - chains of 3+ hops where intermediate nodes have only 2-3 total transactions
  const shellRings = [];
  function dfsPaths(start, current, depth, path, visited) {
    if (depth > 6) return;
    const neighbors = outAdj.get(current) || [];
    for (const e of neighbors) {
      const v = e.to;
      if (visited.has(v)) continue;
      visited.add(v); path.push(v);
      if (path.length >=4) {
        // intermediate nodes are path[1..-2]
        const mids = path.slice(1,-1);
        const ok = mids.every(m => {
          const n = nodes.get(m);
          const total = (n.sent || 0) + (n.recv || 0);
          return total >=2 && total <=3;
        });
        if (ok) shellRings.push({ type:'layered_shell', chain: path.slice() });
      }
      dfsPaths(start, v, depth+1, path, visited);
      path.pop(); visited.delete(v);
    }
  }
  for (const n of nodesArr) {
    dfsPaths(n, n, 1, [n], new Set([n]));
  }

  // Aggregate detected patterns into rings with IDs
  const allRings = [];
  let ringCounter = 1;
  function mkRing(obj) {
    const id = `RING_${String(ringCounter++).padStart(3,'0')}`;
    if (obj.type === 'cycle') {
      const members = obj.members.filter(m=>!excludeSet.has(m));
      if (members.length<2) return null;
      return { ring_id: id, member_accounts: members, pattern_type: 'cycle', risk_score: 90 + (5 - Math.min(5, obj.members.length))*2 };
    }
    if (obj.type === 'fan_in') {
      const members = [obj.target, ...obj.members].filter(m=>!excludeSet.has(m));
      return { ring_id: id, member_accounts: members, pattern_type: 'fan_in', risk_score: 80 };
    }
    if (obj.type === 'fan_out') {
      const members = [obj.source, ...obj.members].filter(m=>!excludeSet.has(m));
      return { ring_id: id, member_accounts: members, pattern_type: 'fan_out', risk_score: 80 };
    }
    if (obj.type === 'layered_shell') {
      const members = obj.chain.filter(m=>!excludeSet.has(m));
      return { ring_id: id, member_accounts: members, pattern_type: 'layered_shell', risk_score: 70 };
    }
    return null;
  }

  for (const r of rings) { const rr = mkRing(r); if (rr) allRings.push(rr); }
  for (const r of smurfRings) { const rr = mkRing(r); if (rr) allRings.push(rr); }
  for (const r of shellRings) { const rr = mkRing(r); if (rr) allRings.push(rr); }

  // Build suspicious accounts list with deterministic scoring
  const suspicious = new Map();
  // helper to add score
  function addSusp(account, score, patterns, ring_id) {
    if (excludeSet.has(account)) return;
    const entry = suspicious.get(account) || { account_id: account, score: 0, patterns: new Set(), rings: new Set() };
    entry.score += score; patterns.forEach(p=>entry.patterns.add(p)); if (ring_id) entry.rings.add(ring_id);
    suspicious.set(account, entry);
  }

  // from rings
  for (const ring of allRings) {
    const base = ring.risk_score;
    for (const a of ring.member_accounts) addSusp(a, base / ring.member_accounts.length, [ring.pattern_type], ring.ring_id);
  }

  // velocity: accounts with many txs in short time
  const accountTxTimes = new Map();
  edges.forEach(e => {
    if (!accountTxTimes.has(e.from)) accountTxTimes.set(e.from, []);
    if (!accountTxTimes.has(e.to)) accountTxTimes.set(e.to, []);
    accountTxTimes.get(e.from).push(new Date(e.timestamp).getTime());
    accountTxTimes.get(e.to).push(new Date(e.timestamp).getTime());
  });
  for (const [acc, times] of accountTxTimes.entries()) {
    const ts = times.sort((a,b)=>a-b);
    // count hits within 24h
    let i=0, maxCount=0;
    for (let j=0;j<ts.length;j++){
      while (ts[j] - ts[i] > 24*3600*1000) i++;
      maxCount = Math.max(maxCount, j-i+1);
    }
    if (maxCount >= 20) addSusp(acc, 20, ['high_velocity'], null);
    else if (maxCount >= 10) addSusp(acc, 10, ['medium_velocity'], null);
  }

  // finalize suspicious_accounts list
  const suspicious_accounts = Array.from(suspicious.values()).map(s => ({
    account_id: s.account_id,
    suspicion_score: Math.min(100, Math.round((s.score)*10)/10),
    detected_patterns: Array.from(s.patterns),
    ring_id: Array.from(s.rings)[0] || null
  })).sort((a,b)=>b.suspicion_score - a.suspicion_score);

  const out = {
    suspicious_accounts,
    fraud_rings: allRings.map(r=>({ ring_id: r.ring_id, member_accounts: r.member_accounts, pattern_type: r.pattern_type, risk_score: r.risk_score })),
    summary: {
      total_accounts_analyzed: nodes.size,
      suspicious_accounts_flagged: suspicious_accounts.length,
      fraud_rings_detected: allRings.length,
      processing_time_seconds: 0
    }
  };
  return out;
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on ${PORT}`));
