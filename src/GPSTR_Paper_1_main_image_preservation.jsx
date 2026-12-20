import React, { useEffect, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, Link, useParams } from 'react-router-dom';
import * as pdfjs from 'pdfjs-dist';
import { createWorker as createOcrWorker } from 'tesseract.js';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { supabase } from './supabase';
import './style.css';

pdfjs.GlobalWorkerOptions.workerSrc = worker;
const LETTERS = ['A', 'B', 'C', 'D'];
const fmt = (n) => `${Math.floor(Math.max(0, n || 0) / 60)}:${String(Math.max(0, n || 0) % 60).padStart(2, '0')}`;

async function pdfText(file, { ocrKannada = false } = {}) {
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];

  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const rows = [];
    for (const item of content.items) {
      if (!item.str?.trim()) continue;
      const y = Math.round(item.transform[5]);
      let row = rows.find(x => Math.abs(x.y - y) < 3);
      if (!row) rows.push(row = { y, s: '' });
      row.s += (row.s ? ' ' : '') + item.str.trim();
    }
    const orderedRows = rows.sort((a, b) => b.y - a.y);
    const selectableText = orderedRows.map(x => x.s).join('\n');

    // Preserve original PDF page crops for Kannada questions. OCR engines
    // can corrupt Kannada glyphs; the rendered source page preserves them.
    if (ocrKannada && /[\u0C80-\u0CFF]/.test(selectableText)) {
      const scale = 1.65;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Could not create canvas for Kannada question images.');
      await page.render({ canvasContext: context, viewport }).promise;

      const starts = orderedRows.map(row => {
        const m = row.s.match(/^\s*Q\s*(\d{1,3})\s*[.)]/i);
        return m ? { number: String(Number(m[1])), y: row.y } : null;
      }).filter(Boolean);

      const markers = [];
      for (let i = 0; i < starts.length; i++) {
        const current = starts[i], next = starts[i + 1];
        const pageTop = page.view[3];
        const top = Math.max(0, Math.floor((pageTop - current.y - 18) * scale));
        const bottom = Math.min(canvas.height, Math.ceil(
          (pageTop - (next ? next.y : page.view[1] + 24) + 20) * scale
        ));
        const height = bottom - top;
        if (height < 40) continue;

        const crop = document.createElement('canvas');
        crop.width = canvas.width;
        crop.height = height;
        const cropContext = crop.getContext('2d');
        if (!cropContext) continue;
        cropContext.drawImage(canvas, 0, top, canvas.width, height, 0, 0, canvas.width, height);
        const dataUrl = crop.toDataURL('image/webp', 0.68);
        crop.width = 0;
        crop.height = 0;
        markers.push('__GPSTR_QIMAGE_' + current.number + '__' + dataUrl);
      }
      canvas.width = 0;
      canvas.height = 0;
      pages.push([selectableText, ...markers].join('\n'));
    } else {
      pages.push(selectableText);
    }
  }
  return pages.join('\n');
}

function findOptionSequence(text) {
  // Handles options extracted on separate lines OR merged into one line.
  // Only explicit A./A) markers are used, avoiding ordinary prose references.
  const re = /(?:^|\s)([A-D])\s*[.)]/g;
  const markers = [];
  let match;
  while ((match = re.exec(text)) !== null) {
    markers.push({
      letter: match[1],
      start: match.index + match[0].search(/[A-D]/),
      end: re.lastIndex
    });
  }
  // Allow stray A./B./C./D. tokens inside assertion/reason prose. Select
  // an ordered A -> B -> C -> D subsequence whose option bodies are non-empty.
  for (let a = 0; a < markers.length; a++) {
    if (markers[a].letter !== 'A') continue;
    for (let b = a + 1; b < markers.length; b++) {
      if (markers[b].letter !== 'B') continue;
      for (let c = b + 1; c < markers.length; c++) {
        if (markers[c].letter !== 'C') continue;
        for (let d = c + 1; d < markers.length; d++) {
          if (markers[d].letter !== 'D') continue;
          const group = [markers[a], markers[b], markers[c], markers[d]];
          const options = group.map((item, j) =>
            text.slice(item.end, group[j + 1]?.start ?? text.length).trim()
          );
          if (options.every(option => option.length >= 2)) {
            return { stem: text.slice(0, group[0].start).trim(), options };
          }
        }
      }
    }
  }
  return null;
}

function normalizeKannadaOcrText(text) {
  // Tesseract's Kannada model commonly confuses Latin option labels:
  // B -> 8, C -> Kannada zero (೦), D -> Kannada one (೧),
  // and Q5 -> QS. Normalize only line-leading labels.
  return String(text || '').replace(/\r/g, '').split('\n').map(line => {
    let value = line;

    value = value.replace(
      /^(\s*Q\s*)([0-9SIlO]{1,3})(\s*[.)])/i,
      (_, prefix, digits, suffix) => {
        const normalized = digits.toUpperCase()
          .replace(/S/g, '5')
          .replace(/[Il]/g, '1')
          .replace(/O/g, '0');
        return prefix + normalized + suffix;
      }
    );

    value = value.replace(/^\s*8\s*[.)]\s*/, 'B. ');
    value = value.replace(/^\s*(?:೦|0|O)\s*[.)]\s*/, 'C. ');
    value = value.replace(/^\s*(?:೧|1|I|l)\s*[.)]\s*/, 'D. ');
    return value;
  }).join('\n');
}

function mergeKannadaOcr(selectableText, ocrText) {
  const heading = /^\s*Q\s*(\d{1,3})\s*[.)]\s*(.*)$/i;
  const sourceLines = selectableText.replace(/\r/g, '').split('\n');
  const sourceBlocks = new Map();

  // First try to recover options from the selectable PDF layer, including
  // the case where all options were flattened into the question paragraph.
  for (let i = 0; i < sourceLines.length; i++) {
    const h = sourceLines[i].match(heading);
    if (!h) continue;
    const number = String(Number(h[1]));
    let end = i + 1;
    while (end < sourceLines.length && !heading.test(sourceLines[end])) end++;
    const raw = [h[2], ...sourceLines.slice(i + 1, end)].join(' ').replace(/\s+/g, ' ').trim();
    const parsed = findOptionSequence(raw);
    if (parsed) sourceBlocks.set(number, parsed);
    i = end - 1;
  }

  // OCR is evaluated for English and Kannada questions alike. Previously,
  // English questions on a Kannada page were skipped and their OCR options
  // were discarded when no selectable-text option rows existed.
  const ocrLines = normalizeKannadaOcrText(ocrText).split('\n');
  const ocrBlocks = new Map();
  for (let i = 0; i < ocrLines.length; i++) {
    const h = ocrLines[i].match(heading);
    if (!h) continue;
    const number = String(Number(h[1]));
    let end = i + 1;
    while (end < ocrLines.length && !heading.test(ocrLines[end])) end++;
    const raw = [h[2], ...ocrLines.slice(i + 1, end)].join(' ').replace(/\s+/g, ' ').trim();
    const parsedOcr = findOptionSequence(raw);
    const parsedSource = sourceBlocks.get(number);
    const sourceText = parsedSource ? [parsedSource.stem, ...parsedSource.options].join(' ') : '';
    const ocrHasKannada = /[\u0C80-\u0CFF]/.test(raw);

    // A PDF text layer may contain valid Unicode code points but still map
    // to the WRONG visible Kannada glyphs because of a broken font/CMap.
    // Replacement-character checks cannot detect this. When OCR recovers
    // Kannada text from the rendered page, prefer that visible-page result.
    const chosen = parsedOcr && ocrHasKannada
      ? parsedOcr
      : (parsedSource || parsedOcr);
    if (chosen) {
      const stem = String(chosen.stem || '').replace(/\s+/g, ' ').trim();
      ocrBlocks.set(number, [
        `Q${number}. ${stem}`,
        ...chosen.options.map((option, index) => `${'ABCD'[index]}. ${option}`)
      ].join('\n'));
    }
    i = end - 1;
  }

  if (!ocrBlocks.size) return selectableText;
  const merged = sourceLines.slice();
  for (const [number, block] of ocrBlocks) {
    const start = merged.findIndex(line => new RegExp(`^\\s*Q\\s*${number}\\s*[.)]`, 'i').test(line));
    if (start < 0) continue;
    let end = start + 1;
    while (end < merged.length && !/^\s*Q\s*\d{1,3}\s*[.)]/i.test(merged[end])) end++;
    merged.splice(start, end - start, ...block.split('\n'));
  }
  return merged.join('\n');
}

function parseQuestions(text) {
  const imageByNumber = {};
  const cleanText = text.replace(/__GPSTR_QIMAGE_(\d{1,3})__(data:image\/webp;base64,[A-Za-z0-9+/=]+)/g,
    (_, number, dataUrl) => {
      imageByNumber[String(Number(number))] = dataUrl;
      return '';
    });
  const lines = cleanText.replace(/\r/g, '').split('\n').map(x => x.trim());
  const starts = [];
  const seen = new Set();
  lines.forEach((line, i) => {
    const h = line.match(/^Q\s*(\d{1,3})\s*[.)]\s*(.*)$/i);
    if (!h) return;
    const n = Number(h[1]);
    if (n < 1 || n > 200 || seen.has(String(n))) return;
    seen.add(String(n));
    starts.push({ n, i, first: h[2] });
  });

  return starts.map((item, index) => {
    const next = starts[index + 1]?.i ?? lines.length;
    const chunk = [item.first, ...lines.slice(item.i + 1, next)]
      .join(' ')
      .replace(/GPSTR\s+CBT\s+Mini\s+Test\s+\d+\s+Page\s+\d+/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^(?:Q\s*\d{1,3}\s*[.)]\s*)+/i, '')
      .trim();
    const parsed = findOptionSequence(chunk);
    return {
      number: String(item.n),
      text: parsed?.stem || chunk,
      options: parsed?.options || ['', '', '', ''],
      image_data: imageByNumber[String(item.n)] || null
    };
  });
}

function parseKey(text) {
  // Supports both compact and explanatory answer-key formats:
  // Q1. B. Option text
  // Q1. Correct answer: B. Option text
  // Flattened PDF text and line breaks are both supported.
  const source = String(text || '').replace(/\r/g, ' ').replace(/\s+/g, ' ');
  const numbered = {};
  const rowPattern = /\bQ\s*(\d{1,3})\s*[.)\-:]\s*(?:correct\s+answer\s*:\s*)?([A-D])\s*[.)]/gi;
  let match;
  while ((match = rowPattern.exec(source)) !== null) {
    const number = String(Number(match[1]));
    const answer = LETTERS.indexOf(match[2].toUpperCase());
    if (Number(number) >= 1 && Number(number) <= 200 && answer >= 0) numbered[number] = answer;
  }
  if (Object.keys(numbered).length > 0) return numbered;

  // Fallback for unnumbered lines such as "Correct answer: B".
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const key = {};
  let nextNumber = 1;
  for (const line of lines) {
    const numberedLine = line.match(/^\s*Q\s*(\d{1,3})\s*[.)\-:]\s*(?:correct\s+answer\s*:\s*)?([A-D])\s*[.)]/i);
    if (numberedLine) {
      const n = Number(numberedLine[1]);
      if (n >= 1 && n <= 200) key[String(n)] = LETTERS.indexOf(numberedLine[2].toUpperCase());
      continue;
    }
    const plainLine = line.match(/^\s*(?:correct\s+answer\s*:\s*)?([A-D])\s*[.)]\s+\S/i);
    if (plainLine && nextNumber <= 200) key[String(nextNumber++)] = LETTERS.indexOf(plainLine[1].toUpperCase());
  }
  return key;
}
function validate(qs,key) {
  const seen=new Set(), issues=[];
  qs.forEach(q=>{
    if(seen.has(q.number)) issues.push(`Duplicate question number ${q.number}`);
    seen.add(q.number);
    if(!q.text || q.text.length<5) issues.push(`Q${q.number}: question text looks incomplete`);
    if(!Array.isArray(q.options) || q.options.length!==4 || q.options.some(x=>!String(x||'').trim())) issues.push(`Q${q.number}: one or more options could not be extracted; recheck the source PDF`);
    if(!Number.isInteger(key[q.number])||key[q.number]<0||key[q.number]>3) issues.push(`Q${q.number}: answer missing from answer key`);
  });
  Object.keys(key).forEach(n=>{if(!seen.has(n)) issues.push(`Answer key has Q${n}, but paper does not`);});
  return issues;
}
function Header(){return <header><Link to="/" className="brand">GPSTR <b>EXAM PORTAL</b></Link><Link to="/admin">Admin</Link></header>;}
function Home(){return <><Header/><main className="hero"><p className="eyebrow">DIGITAL EXAMINATION PLATFORM</p><h1>Practice like it’s<br/><em>exam day.</em></h1><p>Secure online examinations with PDF import, validation and timed candidate attempts.</p><Link className="btn" to="/admin">Open administrator dashboard →</Link></main></>;}

function Admin(){
  const [session,setSession]=useState(null),[email,setEmail]=useState(''),[password,setPassword]=useState('');
  const [title,setTitle]=useState('GPSTR Paper 1 Mock'),[minutes,setMinutes]=useState(120),[marks,setMarks]=useState(1),[negative,setNegative]=useState(0);
  const [paper,setPaper]=useState(null),[keyFile,setKeyFile]=useState(null),[qs,setQs]=useState([]),[key,setKey]=useState({}),[issues,setIssues]=useState([]);
  const [status,setStatus]=useState('Sign in to administer examinations.'),[busy,setBusy]=useState(false),[published,setPublished]=useState(null),[exams,setExams]=useState([]),[results,setResults]=useState([]),[selected,setSelected]=useState('');
  useEffect(()=>{if(!supabase)return;supabase.auth.getSession().then(({data})=>setSession(data.session));const {data}=supabase.auth.onAuthStateChange((_e,s)=>setSession(s));return()=>data.subscription.unsubscribe();},[]);
  const loadExams=useCallback(async()=>{if(!session)return;const {data,error}=await supabase.rpc('admin_list_exams');if(error){setStatus('Could not load exams: '+error.message);return;}setExams(Array.isArray(data)?data:[]);},[session]);
  useEffect(()=>{if(session)loadExams();},[session,loadExams]);
  async function signIn(e){e.preventDefault();setBusy(true);const {data,error}=await supabase.auth.signInWithPassword({email,password});setBusy(false);if(error){setStatus('Sign-in failed: '+error.message);return;}setSession(data.session);setStatus('Signed in.');}
  async function readPdfs(){
    if(!paper||!keyFile){setStatus('Select both PDF files.');return;}
    setBusy(true);setStatus('Reading PDFs…');
    try{
      const [pt,kt]=await Promise.all([pdfText(paper,{ocrKannada:true}),pdfText(keyFile)]);
      if(pt.trim().length<100)throw Error('Question paper appears scanned or has no selectable text. OCR is required.');
      if(kt.trim().length<10)throw Error('Answer key appears scanned or has no selectable text.');
      const q=parseQuestions(pt),k=parseKey(kt),problems=validate(q,k);
      setQs(q);setKey(k);setIssues(problems);setStatus(`OCR read ${q.length} question blocks and ${Object.keys(k).length} answer entries. Check every Kannada line against the PDF before publishing.`);
    }catch(e){setStatus('Import error: '+e.message);}finally{setBusy(false);}
  }
  async function publish(){
    if(!qs.length||issues.length||qs.some(q=>!q.text?.trim()||q.options?.length!==4||q.options.some(o=>!String(o||'').trim()))){setStatus('Publishing blocked: every question must have a complete stem and four extracted options. Re-import or correct the PDF first.');return;}
    const code=String(Math.floor(100000+Math.random()*900000));
    const publicQs=qs.map(({number,text,options,image_data})=>({number,text,options,image_data}));
    setBusy(true);setStatus('Publishing to Supabase…');
    const {data,error}=await supabase.rpc('publish_exam',{p_title:title.trim(),p_questions:publicQs,p_answer_key:key,p_access_code:code,p_duration_seconds:Number(minutes)*60,p_marks_per_question:Number(marks),p_negative_marks:Number(negative)});
    setBusy(false);
    if(error){setStatus('Publish failed: '+error.message);return;}
    setPublished({id:data,code});setStatus('Published. Share the candidate link and access code securely.');loadExams();
  }
  async function showResults(id){setSelected(id);const {data,error}=await supabase.rpc('admin_exam_results',{p_exam_id:id});if(error){setStatus('Results error: '+error.message);return;}setResults(Array.isArray(data)?data:[]);}
  async function signOut(){await supabase.auth.signOut();setSession(null);setExams([]);setResults([]);}
  if(!supabase)return <><Header/><main className="page panel"><h1>Supabase configuration missing</h1><p>Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel.</p></main></>;
  if(!session)return <><Header/><main className="page panel"><h1>Administrator sign in</h1><form onSubmit={signIn}><label>Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label><label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required/></label><button className="btn" disabled={busy}>Sign in</button></form><p>{status}</p></main></>;
  return <><Header/><main className="page"><div className="top"><h1>Administrator dashboard</h1><button onClick={signOut}>Sign out</button></div><p>{session.user.email}</p><p>{status}</p>
    <section className="panel"><h2>Import examination</h2>
      <label>Exam title<input value={title} onChange={e=>setTitle(e.target.value)}/></label>
      <label>Duration in minutes<input type="number" min="1" value={minutes} onChange={e=>setMinutes(e.target.value)}/></label>
      <label>Marks per question<input type="number" min="0" step="0.25" value={marks} onChange={e=>setMarks(e.target.value)}/></label>
      <label>Negative marks per wrong answer<input type="number" min="0" step="0.25" value={negative} onChange={e=>setNegative(e.target.value)}/></label>
      <label>Question paper PDF<input type="file" accept="application/pdf" onChange={e=>setPaper(e.target.files?.[0]||null)}/>{paper?.name}</label>
      <label>Answer key PDF<input type="file" accept="application/pdf" onChange={e=>setKeyFile(e.target.files?.[0]||null)}/>{keyFile?.name}</label>
      <button className="btn" onClick={readPdfs} disabled={busy}>Read both PDFs and validate</button>
    </section>
    {qs.length>0&&<><section className="panel"><h2>Import summary</h2><div className="stats"><b>{qs.length}<small>Question blocks</small></b><b>{Object.keys(key).length}<small>Answer entries</small></b><b>{issues.length}<small>Issues to review</small></b></div></section>
      <section className="panel"><h2>Validation report</h2>{issues.length?issues.map((x,i)=><p className="issue" key={i}>⚠ {x}</p>):<p className="good">Automated checks passed. Verify every question against the original PDFs before publishing.</p>}</section>
      <section className="panel"><h2>Question preview</h2>{qs.map(q=><article className="q" key={q.number}><b>Q{q.number}</b>{q.image_data?<img style={{display:'block',width:'100%',height:'auto',maxHeight:'55vh',objectFit:'contain',margin:'10px 0'}} src={q.image_data} alt={'Original PDF question '+q.number}/>:<><p>{q.text}</p>{q.options.map((o,i)=><p key={i}>{LETTERS[i]}. {o||<i>Option not detected</i>}</p>)}</>}<p><b>Answer key:</b> {LETTERS[key[q.number]]||'Missing'}</p></article>)}</section>
      <section className="panel"><button className="btn" disabled={busy||issues.length>0} onClick={publish}>Publish examination</button>{published&&<p>Candidate link: {location.origin}/exam/{published.id}<br/>Access code: <b>{published.code}</b></p>}</section></>}
    <section className="panel"><div className="top"><h2>Published examinations</h2><button onClick={loadExams}>Refresh</button></div>{exams.length===0?<p>No examinations found.</p>:exams.map(x=><article className="q" key={x.id}><b>{x.title}</b><p>{x.published?'Published':'Unpublished'} · Attempts: {x.attempts??0}</p><button onClick={()=>showResults(x.id)}>View results</button></article>)}</section>
    {selected&&<section className="panel"><h2>Candidate results</h2>{results.length===0?<p>No submitted attempts yet.</p>:<div style={{overflowX:'auto'}}><table><thead><tr><th>Candidate</th><th>Correct</th><th>Incorrect</th><th>Unanswered</th><th>Score</th><th>Time (sec)</th></tr></thead><tbody>{results.map((r,i)=><tr key={i}><td>{r.candidate_name}</td><td>{r.correct}</td><td>{r.incorrect}</td><td>{r.unanswered}</td><td>{r.score}</td><td>{r.time_taken_seconds}</td></tr>)}</tbody></table></div>}</section>}
  </main></>;
}

function Candidate(){
  const {slug}=useParams(),[name,setName]=useState(''),[code,setCode]=useState(''),[attempt,setAttempt]=useState(null),[answers,setAnswers]=useState({}),[idx,setIdx]=useState(0),[left,setLeft]=useState(0),[result,setResult]=useState(null),[status,setStatus]=useState('Enter your name and access code.'),[busy,setBusy]=useState(false);
  const storageKey='gpstr_attempt_'+slug;
  useEffect(()=>{try{const saved=sessionStorage.getItem(storageKey);if(saved){const a=JSON.parse(saved);if(a.attempt_id&&a.candidate_token){setAttempt(a);setLeft(Math.max(0,Math.floor((new Date(a.expires_at).getTime()-Date.now())/1000)));}}}catch{}},[storageKey]);
  async function start(e){
    e.preventDefault();setBusy(true);
    const {data,error}=await supabase.rpc('start_exam',{p_exam_id:slug,p_candidate_name:name.trim(),p_access_code:code.trim()});
    setBusy(false);if(error){setStatus('Unable to start: '+error.message);return;}
    const a={attempt_id:data.attempt_id,candidate_token:data.candidate_token,title:data.title,questions:data.questions,duration_seconds:data.duration_seconds,expires_at:new Date(Date.now()+Number(data.duration_seconds)*1000).toISOString()};
    sessionStorage.setItem(storageKey,JSON.stringify(a));setAttempt(a);setLeft(Number(data.duration_seconds));setStatus('Exam started. Answers are saved to the server when selected.');
  }
  const submit=useCallback(async()=>{
    if(!attempt||result||busy)return;
    setBusy(true);setStatus('Submitting examination…');
    const {data,error}=await supabase.rpc('submit_exam',{p_attempt_id:attempt.attempt_id,p_candidate_token:attempt.candidate_token});
    setBusy(false);
    if(error){setStatus('Submission failed: '+error.message+'. Keep this page open and retry.');return;}
    setResult(data);sessionStorage.removeItem(storageKey);setStatus('Examination submitted.');
  },[attempt,result,busy,storageKey]);
  useEffect(()=>{
    if(!attempt||result)return;
    const timer=setInterval(()=>setLeft(s=>Math.max(0,s-1)),1000);
    return()=>clearInterval(timer);
  },[attempt,result]);
  useEffect(()=>{if(attempt&&!result&&left===0)submit();},[attempt,result,left,submit]);
  async function choose(option){
    if(busy||result)return;
    const q=attempt.questions[idx],n=String(q.number);
    setAnswers(old=>({...old,[n]:option}));
    const {error}=await supabase.rpc('save_exam_answer',{p_attempt_id:attempt.attempt_id,p_candidate_token:attempt.candidate_token,p_question_number:n,p_selected_option:option});
    if(error)setStatus('Answer could not be saved: '+error.message+'. Select it again to retry.');
  }
  if(!supabase)return <main className="page panel">Exam service is not configured.</main>;
  if(!attempt&&!result)return <><Header/><main className="page panel"><h1>Candidate examination</h1><form onSubmit={start}><label>Candidate name<input value={name} onChange={e=>setName(e.target.value)} required minLength="2"/></label><label>Access code<input value={code} onChange={e=>setCode(e.target.value)} required/></label><button className="btn" disabled={busy}>{busy?'Starting…':'Start examination'}</button></form><p>{status}</p></main></>;
  if(result)return <><Header/><main className="page panel"><h1>Examination submitted</h1><div className="stats"><b>{result.correct}<small>Correct</small></b><b>{result.incorrect}<small>Incorrect</small></b><b>{result.unanswered}<small>Unanswered</small></b><b>{result.score}<small>Score</small></b></div><p>Attempted: {result.attempted??(result.correct+result.incorrect)} · Time taken: {fmt(result.time_taken_seconds)}</p><section className="panel"><h2>Review incorrect and unanswered questions</h2>{(result.review_questions||[]).length===0?<p>Excellent! You answered every question correctly.</p>:(result.review_questions||[]).map((item,i)=><article className="q" key={item.number||i}><b>Question {item.number}</b><p>{item.text}</p>{(item.options||[]).map((option,j)=><p key={j}>{LETTERS[j]}. {option}</p>)}<p><b>Status:</b> {item.status==='unanswered'?'Not attempted':'Incorrect'}</p><p><b>Your answer:</b> {Number.isInteger(item.selected_option)?LETTERS[item.selected_option]:'Not attempted'}</p><p><b>Correct answer:</b> <span className="good">{LETTERS[item.correct_option]||'Unknown'}</span></p></article>)}</section></main></>;
  if(!attempt.questions?.length)return <main className="page panel">No questions were returned. {status}</main>;
  const q=attempt.questions[idx],attempted=Object.keys(answers).length;
  return <main className="page panel"><div className="top"><b>{attempt.title}</b><b>Time left: {fmt(left)}</b></div><p>Question {idx+1} of {attempt.questions.length}</p>{q.image_data?<img style={{display:'block',width:'100%',height:'auto',maxHeight:'65vh',objectFit:'contain',margin:'12px 0 20px',borderRadius:'8px'}} src={q.image_data} alt={'Question '+q.number+' from original PDF'}/>:<h2>{q.text}</h2>}
    {q.options.map((o,i)=><button key={i} className={'answer '+(answers[String(q.number)]===i?'selected':'')} onClick={()=>choose(i)} disabled={busy}>{LETTERS[i]}{q.image_data?'':'. '+o}</button>)}
    <div className="top"><button disabled={idx===0} onClick={()=>setIdx(x=>Math.max(0,x-1))}>Previous</button><button disabled={idx===attempt.questions.length-1} onClick={()=>setIdx(x=>Math.min(attempt.questions.length-1,x+1))}>Next</button><button className="btn" disabled={busy} onClick={submit}>Submit exam</button></div>
    <section className="progress-summary"><b>Exam Progress</b><div className="progress-counts"><span className="attempted-count">{attempted} Attempted</span><span className="unattempted-count">{attempt.questions.length-attempted} Not attempted</span></div></section><p>{status}</p>
  </main>;
}
function App(){return <Routes><Route path="/" element={<Home/>}/><Route path="/admin" element={<Admin/>}/><Route path="/exam/:slug" element={<Candidate/>}/></Routes>;}
createRoot(document.getElementById('root')).render(<BrowserRouter><App/></BrowserRouter>);
