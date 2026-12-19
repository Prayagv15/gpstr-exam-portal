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
  let ocrWorker = null;

  try {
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
      const selectableText = rows.sort((a, b) => b.y - a.y).map(x => x.s).join('\n');

      // For question papers, OCR the rendered page image. The searchable text
      // layer in these Kannada PDFs has broken glyph mappings even though the
      // rendered page itself is legible. Keep answer-key extraction selectable
      // text so its two-column explanation layout cannot confuse OCR.
      if (ocrKannada) {
        if (!ocrWorker) {
          ocrWorker = await createOcrWorker('kan+eng');
          await ocrWorker.setParameters({ tessedit_pageseg_mode: '3' });
        }
        const viewport = page.getViewport({ scale: 3 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Could not create a canvas for Kannada OCR.');
        await page.render({ canvasContext: context, viewport }).promise;
        const result = await ocrWorker.recognize(canvas);
        const ocrText = (result.data.text || '').trim();
        canvas.width = 0;
        canvas.height = 0;
        pages.push(mergeKannadaOcr(selectableText, ocrText));
      } else {
        pages.push(selectableText);
      }
    }
  } finally {
    if (ocrWorker) await ocrWorker.terminate();
  }
  return pages.join('\n');
}

function mergeKannadaOcr(selectableText, ocrText) {
  const heading = /^\s*Q\s*(\d{1,3})\s*[.)]\s*(.*)$/i;
  const sourceLines = selectableText.replace(/\r/g, '').split('\n');
  const sourceBlocks = new Map();

  // Keep the selectable PDF layer's option rows. Even when its Kannada glyphs
  // are imperfect, its A/B/C/D row boundaries and option wording are often
  // preserved much better than the OCR labels.
  for (let i = 0; i < sourceLines.length; i++) {
    const match = sourceLines[i].match(heading);
    if (!match) continue;
    const number = String(Number(match[1]));
    let end = i + 1;
    while (end < sourceLines.length && !heading.test(sourceLines[end])) end++;
    const blockLines = sourceLines.slice(i, end);
    const firstOption = blockLines.findIndex((line, index) => index > 0 && /^\s*[A-D]\s*[.)]\s*\S/i.test(line));
    if (firstOption > 0) {
      const optionRows = blockLines.slice(firstOption).filter(line => /^\s*[A-D]\s*[.)]\s*\S/i.test(line));
      const byLetter = {};
      for (const line of optionRows) {
        const m = line.match(/^\s*([A-D])\s*[.)]\s*(.*)$/i);
        if (m && !byLetter[m[1].toUpperCase()]) byLetter[m[1].toUpperCase()] = m[2].trim();
      }
      if (['A','B','C','D'].every(letter => byLetter[letter])) {
        sourceBlocks.set(number, {
          stemRows: Math.max(1, firstOption),
          options: ['A','B','C','D'].map(letter => `${letter}. ${byLetter[letter]}`)
        });
      }
    }
    i = end - 1;
  }

  const ocrLines = ocrText.replace(/\r/g, '').split('\n');
  const ocrBlocks = new Map();
  for (let i = 0; i < ocrLines.length; i++) {
    const match = ocrLines[i].match(heading);
    if (!match) continue;
    const number = String(Number(match[1]));
    let end = i + 1;
    while (end < ocrLines.length && !heading.test(ocrLines[end])) end++;
    const blockLines = ocrLines.slice(i, end).map(line => line.trim()).filter(Boolean);
    if (!blockLines.some(line => /[\u0C80-\u0CFF]/.test(line))) { i = end - 1; continue; }

    const source = sourceBlocks.get(number);
    let stemLines;
    if (source) {
      // Prefer an explicit OCR A-option boundary when present (common when
      // Tesseract puts all four Kannada choices on the same line as the stem).
      const joined = blockLines.join(' ');
      const optionStart = joined.search(/(?:^|\s)A(?:\s*[.):]\s*|\s+(?=[0-9\u0C80-\u0CFF]))/);
      if (optionStart > 0) {
        stemLines = [joined.slice(0, optionStart).trim()];
      } else {
        // Some pages lose every option label in OCR. Use the source PDF's
        // measured stem-row count, then append its separately extracted A-D rows.
        stemLines = blockLines.slice(0, Math.min(blockLines.length, source.stemRows));
      }
    } else {
      // Fallback for papers whose selectable layer has no usable option rows.
      const firstOption = blockLines.findIndex((line, index) => index > 0 && /(?:^|\s)[ABCD0](?:\s*[.):]|\s+(?=[\u0C80-\u0CFF0-9]))/.test(line));
      stemLines = blockLines.slice(0, firstOption > 0 ? firstOption : blockLines.length);
    }
    if (!stemLines.length) stemLines = [blockLines[0]];
    const first = stemLines[0].replace(heading, `Q${number}. $2`).trim();
    const cleanStem = [first, ...stemLines.slice(1)].join(' ').replace(/\s+/g, ' ').trim();
    const rebuilt = [`Q${number}. ${cleanStem}`];
    if (source) rebuilt.push(...source.options);
    ocrBlocks.set(number, rebuilt.join('\n'));
    i = end - 1;
  }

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
  const lines = text.replace(/\r/g, '').split('\n').map(x => x.trim());
  const starts = [];
  const seen = new Set();

  // Only explicit Q-number headings start a question. This prevents OCR
  // fragments and page footers from creating phantom questions.
  lines.forEach((line, i) => {
    const m = line.match(/^Q\s*(\d{1,3})\s*[.)]\s*(.*)$/i);
    if (!m) return;
    const n = Number(m[1]);
    if (n < 1 || n > 200 || seen.has(String(n))) return;
    seen.add(String(n));
    starts.push({ n, i, first: m[2] });
  });

  return starts.map((st, k) => {
    const nextStart = starts[k + 1]?.i ?? lines.length;
    const chunk = [st.first, ...lines.slice(st.i + 1, nextStart)]
      .join(' ')
      .replace(/GPSTR\s+CBT\s+Mini\s+Test\s+\d+\s+Page\s+\d+/gi, ' ')
      .replace(/\s+/g, ' ')
      // Remove duplicate question labels introduced by OCR (e.g. Q4. Q4. text).
      // The interface already renders the question number separately.
      .replace(/^(?:Q\s*\d{1,3}\s*[.)]\s*)+/i, '')
      .trim();

    // OCR sometimes removes punctuation after Kannada option labels, producing
    // text such as: "... ಗುರುತಿಸಿ. A ಮನೆ B ಮರ C ಮಾನವೀಯತೆ D ಹೊ...".
    // Accept either A. / A) / A: or a bare A followed by whitespace, but only
    // split when a complete A-B-C-D sequence is present in that order.
    const labelRe = /(^|\s)([ABCD0])(?:\s*[.):]\s*|\s+(?=[\u0C80-\u0CFF0-9]))/g;
    const candidates = [];
    let m;
    while ((m = labelRe.exec(chunk)) !== null) {
      const start = m.index + m[1].length;
      const at = labelRe.lastIndex;
      candidates.push({ letter: m[2] === '0' ? 'D' : m[2], start, at });
    }

    let sequence = null;
    for (let i = 0; i <= candidates.length - 4; i++) {
      if (candidates[i].letter === 'A' &&
          candidates[i + 1].letter === 'B' &&
          candidates[i + 2].letter === 'C' &&
          candidates[i + 3].letter === 'D') {
        // Each option must contain at least one meaningful character before
        // the next label; this avoids splitting ordinary prose on isolated A-D.
        const spans = candidates.slice(i, i + 4);
        const valid = spans.every((item, j) => {
          const stop = spans[j + 1]?.start ?? chunk.length;
          return chunk.slice(item.at, stop).trim().length > 0;
        });
        if (valid) { sequence = spans; break; }
      }
    }

    const options = ['', '', '', ''];
    let stem = chunk;
    if (sequence) {
      stem = chunk.slice(0, sequence[0].start).trim();
      for (let j = 0; j < 4; j++) {
        options[j] = chunk.slice(sequence[j].at, sequence[j + 1]?.start ?? chunk.length).trim();
      }
    }

    return { number: String(st.n), text: stem, options };
  });
}

function parseKey(text) {
  // The uploaded answer-key PDF is a two-column table. Its searchable text
  // contains numbered rows such as "Q1. A. Sublimation". Extract by question
  // number from the whole text, not by assuming each row begins with A/B/C/D.
  const source = String(text || '').replace(/\r/g, ' ').replace(/\s+/g, ' ');
  const numbered = {};
  const rowPattern = /\bQ\s*(\d{1,3})\s*[.)\-:]\s*([A-D])\s*[.)]/gi;
  let match;
  while ((match = rowPattern.exec(source)) !== null) {
    const number = String(Number(match[1]));
    const answer = LETTERS.indexOf(match[2].toUpperCase());
    if (Number(number) >= 1 && Number(number) <= 200 && answer >= 0) numbered[number] = answer;
  }
  if (Object.keys(numbered).length >= 8) return numbered;

  // Fallback for unnumbered answer-key tables.
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const ordered = [];
  for (const line of lines) {
    const m = line.match(/^\s*([A-D])\s*[.)]\s+(\S.*)$/i);
    if (m) ordered.push(LETTERS.indexOf(m[1].toUpperCase()));
  }
  const key = {};
  ordered.slice(0, 200).forEach((answer, index) => { key[String(index + 1)] = answer; });
  return key;
}
function validate(qs,key) {
  const seen=new Set(), issues=[];
  qs.forEach(q=>{
    if(seen.has(q.number)) issues.push(`Duplicate question number ${q.number}`);
    seen.add(q.number);
    if(q.text.length<5) issues.push(`Q${q.number}: question text looks incomplete`);
    if(q.options.some(x=>!x)) issues.push(`Q${q.number}: one or more options could not be extracted`);
    if(!Number.isInteger(key[q.number])||key[q.number]<0||key[q.number]>3) issues.push(`Q${q.number}: answer missing from answer key`);
  });
  Object.keys(key).forEach(n=>{if(!seen.has(n)) issues.push(`Answer key has Q${n}, but paper does not`);});
  return issues;
}
function Header(){return <header><Link to="/" className="brand">GPSTR <b>EXAM PORTAL</b></Link><Link to="/admin">Admin</Link></header>;}
function Home(){return <><Header/><main className="hero"><p className="eyebrow">DIGITAL EXAMINATION PLATFORM</p><h1>Practice like it’s<br/><em>exam day.</em></h1><p>Secure online examinations with PDF import, validation and timed candidate attempts.</p><Link className="btn" to="/admin">Open administrator dashboard →</Link></main></>;}

function Admin(){
  const [session,setSession]=useState(null),[email,setEmail]=useState(''),[password,setPassword]=useState('');
  const [title,setTitle]=useState('GPSTR Paper 2 Mock'),[minutes,setMinutes]=useState(120),[marks,setMarks]=useState(1),[negative,setNegative]=useState(0);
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
    if(!qs.length||issues.length){setStatus('Resolve all validation issues before publishing.');return;}
    const code=String(Math.floor(100000+Math.random()*900000));
    const publicQs=qs.map(({number,text,options})=>({number,text,options}));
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
      <section className="panel"><h2>Question preview</h2>{qs.map(q=><article className="q" key={q.number}><b>Q{q.number}</b><p>{q.text}</p>{q.options.map((o,i)=><p key={i}>{LETTERS[i]}. {o||<i>Option not detected</i>}</p>)}<p><b>Answer key:</b> {LETTERS[key[q.number]]||'Missing'}</p></article>)}</section>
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
  return <main className="page panel"><div className="top"><b>{attempt.title}</b><b>Time left: {fmt(left)}</b></div><p>Question {idx+1} of {attempt.questions.length}</p><h2>{q.text}</h2>
    {q.options.map((o,i)=><button key={i} className={'answer '+(answers[String(q.number)]===i?'selected':'')} onClick={()=>choose(i)} disabled={busy}>{LETTERS[i]}. {o}</button>)}
    <div className="top"><button disabled={idx===0} onClick={()=>setIdx(x=>Math.max(0,x-1))}>Previous</button><button disabled={idx===attempt.questions.length-1} onClick={()=>setIdx(x=>Math.min(attempt.questions.length-1,x+1))}>Next</button><button className="btn" disabled={busy} onClick={submit}>Submit exam</button></div>
    <section className="progress-summary"><b>Exam Progress</b><div className="progress-counts"><span className="attempted-count">{attempted} Attempted</span><span className="unattempted-count">{attempt.questions.length-attempted} Not attempted</span></div></section><p>{status}</p>
  </main>;
}
function App(){return <Routes><Route path="/" element={<Home/>}/><Route path="/admin" element={<Admin/>}/><Route path="/exam/:slug" element={<Candidate/>}/></Routes>;}
createRoot(document.getElementById('root')).render(<BrowserRouter><App/></BrowserRouter>);
