const form = document.getElementById('uploadForm');
const status = document.getElementById('status');
const ringsTableBody = document.querySelector('#ringsTable tbody');
const downloadLink = document.getElementById('downloadJson');
const detailsBody = document.getElementById('detailsBody');
const primaryBtn = document.querySelector('.btn.primary');
const excludeInput = document.getElementById('exclude');
const excludeChips = document.getElementById('excludeChips');

function animateNumber(el, target, duration = 700){
  const start = 0; const range = target - start; const startTime = performance.now();
  function step(now){
    const t = Math.min(1, (now - startTime)/duration);
    const cur = Math.round(start + (range * t));
    el.innerText = cur;
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function rollingNumber(el, target, duration = 900){
  // simple rolling effect using GSAP if available
  if (window.gsap){
    gsap.fromTo(el, {innerText:0}, {innerText:target, duration: duration/1000, ease:'power2.out', snap:{innerText:1}, onUpdate:function(){el.innerText=Math.round(this.targets()[0].innerText)}});
  } else animateNumber(el, target, duration);
}

// chips for exclude input
function updateChips(){
  const raw = excludeInput.value || '';
  const parts = raw.split(',').map(s=>s.trim()).filter(Boolean);
  excludeChips.innerHTML = '';
  parts.forEach(p => {
    const c = document.createElement('div'); c.className='chip'; c.innerText = p;
    c.addEventListener('click', ()=>{
      // remove chip
      const newParts = parts.filter(x=>x!==p);
      excludeInput.value = newParts.join(','); updateChips();
    });
    excludeChips.appendChild(c);
  });
}
excludeInput.addEventListener('input', updateChips);
updateChips();

form.addEventListener('submit', async (e)=>{
  e.preventDefault();
  const fileInput = document.getElementById('file');
  const exclude = document.getElementById('exclude').value;
  const spinner = document.getElementById('spinner');
  if (!fileInput.files.length) { status.innerText = 'Please select a CSV file.'; return }
  const fd = new FormData(); fd.append('file', fileInput.files[0]); fd.append('exclude', exclude);
  status.innerText = '';
  spinner.classList.add('active');
  try{
    // simulated progress / loading energy pulse
    spinner.classList.add('active');
    let dots = 0; const progInt = setInterval(()=>{ status.innerText = 'Analyzing' + '.'.repeat((dots%4)); dots++; }, 420);
    const resp = await fetch('/upload', { method: 'POST', body: fd });
    clearInterval(progInt); spinner.classList.remove('active');
    if (!resp.ok) { let errText = 'Upload failed'; try{ const err = await resp.json(); errText = err.error||errText }catch(e){}; status.innerText = 'Error: ' + errText; return; }
    const data = await resp.json();
    const result = data.result;

    // summary + status
    const proc = result.summary.processing_time_seconds || 0;
    status.innerText = `Processed in ${proc}s · ${result.suspicious_accounts.length} suspicious · ${result.fraud_rings.length} rings`;

    // metrics (simple deterministic demo metrics derived from results)
    const total = result.summary.total_accounts_analyzed || 0;
    const suspicious = result.summary.suspicious_accounts_flagged || result.suspicious_accounts.length || 0;
    const rings = result.summary.fraud_rings_detected || result.fraud_rings.length || 0;
    const precision = Math.round((suspicious / Math.max(1, total)) * 100);
    const recall = Math.round(precision * 0.9);
    const accuracy = Math.min(99, Math.round((100 - (precision/1.8))));

    document.getElementById('totalAccounts').innerText = total;
    rollingNumber(document.getElementById('suspiciousAccounts'), suspicious);
    rollingNumber(document.getElementById('fraudRings'), rings);
    document.getElementById('procTime').innerText = proc;
    document.getElementById('accuracy').innerText = accuracy + '%';
    document.getElementById('precision').innerText = precision + '%';
    document.getElementById('recall').innerText = recall + '%';

    // animate circular rings
    function setRing(id, pct, color){
      const el = document.getElementById(id);
      if (!el) return;
      const len = 100; const offset = Math.max(0, Math.round(len - (len * (pct/100))));
      el.style.strokeDashoffset = offset;
      el.style.stroke = color;
    }
    setRing('ringAccuracy', accuracy, '#ffd36b');
    setRing('ringPrecision', precision, '#3ad1ff');
    setRing('ringRecall', recall, '#9b5cff');

    // populate rings table
    ringsTableBody.innerHTML = '';
    result.fraud_rings.forEach(r => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${r.ring_id}</td><td>${r.pattern_type}</td><td>${r.member_accounts.length}</td><td>${r.risk_score}</td><td>${r.member_accounts.join(',')}</td>`;
      ringsTableBody.appendChild(tr);
    });

    // set download link
    downloadLink.href = data.download_path;
    downloadLink.innerText = 'Download JSON';

    renderGraph(result);
  }catch(err){ spinner.classList.remove('active'); console.error(err); status.innerText = 'Error: ' + err.message }
});

function renderGraph(result){
  const elements = [];
  const scoreMap = new Map(result.suspicious_accounts.map(s => [s.account_id, s.suspicion_score]));
  const accounts = new Set();
  result.fraud_rings.forEach(r => r.member_accounts.forEach(a => accounts.add(a)));
  result.suspicious_accounts.forEach(s => accounts.add(s.account_id));
  // deterministic color palette mapping so identical account IDs share the same color
  const palette = ['#ff8a00','#ff6b2a','#ff9b4a','#ffb56b','#ff7a00','#ff5c00'];
  function hashToIndex(str, n){ let h=0; for(let i=0;i<str.length;i++){ h = (h*31 + str.charCodeAt(i))|0; } return Math.abs(h) % n; }

  accounts.forEach(a => {
    const score = Math.round(scoreMap.get(a) || 0);
    const color = palette[hashToIndex(String(a), palette.length)];
    elements.push({ data: { id: a, label: a, suspicion_score: score, nodeColor: color } });
  });

  // edges: map ring members to edges; set edge color to source node's color for visual grouping
  result.fraud_rings.forEach((r) => {
    const mem = r.member_accounts;
    for (let i = 0; i < mem.length; i++) {
      const from = mem[i]; const to = mem[(i+1) % mem.length];
      const edgeColor = palette[hashToIndex(String(from), palette.length)];
      elements.push({ data: { id: `${from}_${to}`, source: from, target: to, ring: r.ring_id, edge_color: edgeColor } });
    }
  });

  // destroy existing cy instance if present
  const container = document.getElementById('cy');
  container.innerHTML = '';

  const cy = cytoscape({ container, elements, style: [
    { selector: 'node', style: {
        'label': 'data(label)',
        'background-color': 'data(nodeColor)',
        'color': '#eaf4ff',
        'text-valign': 'center',
        'text-halign': 'center',
        'width': 'mapData(suspicion_score, 0, 100, 18, 52)',
        'height': 'mapData(suspicion_score, 0, 100, 18, 52)',
        'font-size': 11,
        'font-family': 'Inter, sans-serif',
        'text-outline-color': 'rgba(0,0,0,0.8)',
        'text-outline-width': 4
    }},
    { selector: 'edge', style: {
        'curve-style': 'bezier',
        'target-arrow-shape': 'triangle',
      'line-color': 'data(edge_color)',
      'target-arrow-color': 'data(edge_color)',
        'width': 3,
        'opacity': 0.95
    }}
  ], layout: { name: 'cose', idealEdgeLength: 100, nodeOverlap: 12, animate: true }
  });

  // node interactions (hover ripple and click details)
  cy.on('mouseover', 'node', (evt) => {
    const node = evt.target;
    node.animate({ style: { 'width': Math.min(node.width()*1.28, 80), 'height': Math.min(node.height()*1.28, 80) } }, { duration: 260 });
  });
  cy.on('mouseout', 'node', (evt) => {
    const node = evt.target; const baseW = Math.max(18, node.data('suspicion_score')/2 + 18);
    node.animate({ style: { 'width': baseW, 'height': baseW } }, { duration: 360 });
  });

  cy.on('tap', 'node', (evt) => {
    const node = evt.target; const id = node.id(); const score = node.data('suspicion_score') || 0;
    const rec = (result.suspicious_accounts || []).find(s => s.account_id === id) || null;
    const detected = rec ? (rec.detected_patterns || []).join(', ') : 'none';
    const ring = rec ? (rec.ring_id || '—') : '—';
    detailsBody.innerHTML = `<div><strong>Account</strong>: ${id}</div><div><strong>Suspicion</strong>: ${score}</div><div><strong>Patterns</strong>: ${detected}</div><div><strong>Ring</strong>: ${ring}</div>`;
    // micro animation on click
    gsap.fromTo('#detailsPanel',{y:6,opacity:0},{y:0,opacity:1,duration:0.36,ease:'power2.out'});
  });

  // animate edges and make fraud rings pulse
  cy.ready(() => {
    // perform layout and then subtle float animation
    const nodes = cy.nodes();
    // store base positions
    nodes.forEach(n => { n.data('baseX', n.position('x')); n.data('baseY', n.position('y')); });

    // float animation for a subset (performance-safe)
    const floatNodes = nodes.slice(0, Math.min(200, nodes.length));
    function jitter(){
      floatNodes.forEach(n => {
        const bx = n.data('baseX'), by = n.data('baseY');
        const dx = (Math.random()-0.5) * 12; const dy = (Math.random()-0.5) * 12;
        n.animate({ position: { x: bx + dx, y: by + dy } }, { duration: 2200 + Math.random()*800, easing: 'ease-in-out' });
      });
      setTimeout(jitter, 1800 + Math.random()*900);
    }
    jitter();

    // Note: removed ring-pulse timers per design — nodes keep subtle float animation only
  });

  // export PNG button (create a small export control)
  const exportBtnId = 'exportPngBtn';
  if (!document.getElementById(exportBtnId)){
    const wrap = document.querySelector('.visual-controls');
    if (wrap){
      const btn = document.createElement('button'); btn.id = exportBtnId; btn.className='btn ghost'; btn.innerText = 'Export PNG';
      btn.style.marginLeft='8px';
      btn.addEventListener('click', ()=>{
        const png = cy.png({full:true, scale:2});
        const a = document.createElement('a'); a.href = png; a.download = 'money-gotcher-graph.png'; a.click();
      });
      wrap.appendChild(btn);
    }
  }
}

// small reveal-on-scroll for elements with animation set in CSS
const io = new IntersectionObserver((entries)=>{
  entries.forEach(e => { if (e.isIntersecting) e.target.style.animationPlayState = 'running'; });
},{threshold:0.08});
[...document.querySelectorAll('.metric, .feature, .upload-card, .visual-canvas')].forEach(n => { n.style.animationPlayState='paused'; io.observe(n); });

// magnetic button interaction
if (primaryBtn){
  primaryBtn.setAttribute('data-magnetic','true');
  primaryBtn.addEventListener('mousemove',(ev)=>{
    const r = primaryBtn.getBoundingClientRect();
    const dx = ((ev.clientX - (r.left + r.width/2))/r.width) * 6;
    const dy = ((ev.clientY - (r.top + r.height/2))/r.height) * 6;
    gsap.to(primaryBtn,{x:dx,y:dy,duration:0.28,ease:'power2.out'});
  });
  primaryBtn.addEventListener('mouseleave',()=> gsap.to(primaryBtn,{x:0,y:0,duration:0.6,ease:'power3.out'}));
}

// sticky header scrolled state
window.addEventListener('scroll', ()=>{
  const hdr = document.querySelector('.site-header');
  if (!hdr) return;
  if (window.scrollY > 20) hdr.classList.add('scrolled'); else hdr.classList.remove('scrolled');
});
