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
      } else pages.push(selectableText);
    }
  } finally {
    if (ocrWorker) await ocrWorker.terminate();
  }
  return pages.join('\n');
}

function findOptionSequence(text) {
  const re = /(?:^|\s)([A-D])\s*[.)]/g;
  const markers = [];
  let match;
  while ((match = re.exec(text)) !== null) {
    markers.push({ letter: match[1], start: match.index + match[0].search(/[A-D]/), end: re.lastIndex });
  }
  for (let a = 0; a < markers.length; a++) {
    if (markers[a].letter !== 'A') continue;
    for (let b = a + 1; b < markers.length; b++) {
      if (markers[b].letter !== 'B') continue;
      for (let c = b + 1; c < markers.length; c++) {
        if (markers[c].letter !== 'C') continue;
        for (let d = c + 1; d < markers.length; d++) {
          if (markers[d].letter !== 'D') continue;
          const group = [markers[a], markers[b], markers[c], markers[d]];
          const options = group.map((item, j) => text.slice(item.end, group[j + 1]?.start ?? text.length).trim());
          if (options.every(option => option.length >= 2)) return { stem: text.slice(0, group[0].start).trim(), options };
        }
      }
    }
  }
  return null;
}

function mergeKannadaOcr(selectableText, ocrText) {
  const heading = /^\s*Q\s*(\d{1,3})\s*[.)]\s*(.*)$/i;
  const sourceLines = selectableText.replace(/\r/g, '').split('\n');
  const sourceBlocks = new Map();
  for (let i = 0; i < sourceLines.length; i++) {
    const h = sourceLines[i].match(heading);
    if (!h) continue;
    const number = String(Number(h[1]));
    let end = i + 1;
    while (end < sourceLines.length && !heading.test(sourceLines[end])) end++;
    const raw = [h[2], ...sourceLines.slice(i + 1, end)].join(' ').replace(/\s+/g, ' ').trim();
    // Matching tables contain A-D column labels before the actual choices.
    // Never flatten/rewrite these blocks during OCR merging.
    if (/match the following/i.test(raw)) { i = end - 1; continue; }
    const parsed = findOptionSequence(raw);
    if (parsed) sourceBlocks.set(number, parsed);
    i = end - 1;
  }
  const ocrLines = ocrText.replace(/\r/g, '').split('\n');
  const ocrBlocks = new Map();
  for (let i = 0; i < ocrLines.length; i++) {
    const h = ocrLines[i].match(heading);
    if (!h) continue;
    const number = String(Number(h[1]));
    let end = i + 1;
    while (end < ocrLines.length && !heading.test(ocrLines[end])) end++;
    const raw = [h[2], ...ocrLines.slice(i + 1, end)].join(' ').replace(/\s+/g, ' ').trim();
    if (/match the following/i.test(raw)) { i = end - 1; continue; }
    const parsedOcr = findOptionSequence(raw);
    const parsedSource = sourceBlocks.get(number);
    const sourceText = parsedSource ? [parsedSource.stem, ...parsedSource.options].join(' ') : '';
    const sourceLooksCorrupt = /[�ÃÂÐÑÝŸ]/.test(sourceText);
    const ocrHasKannada = /[\u0C80-\u0CFF]/.test(raw);
    const chosen = parsedOcr && (!parsedSource || (sourceLooksCorrupt && ocrHasKannada)) ? parsedOcr : (parsedSource || parsedOcr);
    if (chosen) {
      const stem = String(chosen.stem || '').replace(/\s+/g, ' ').trim();
      ocrBlocks.set(number, [`Q${number}. ${stem}`, ...chosen.options.map((option, index) => `${'ABCD'[index]}. ${option}`)].join('\n'));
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

function splitEmbeddedQuestionHeadings(value) {
  const source = String(value || '').replace(/\r/g, ' ');
  // Some PDFs expose an entire page as one text line. In that case Q42, Q43,
  // etc. are embedded after the previous question instead of starting a line.
  // Split explicit Q-number headings and sequential bare-number headings
  // whose following words look like a question stem (not numbered statements).
  const marker = /(^|\s)(?:(Q\s*)(\d{1,3})(?:\s*[.)])?|(\d{1,3})\s*[.)])\s+/gi;
  const matches = [];
  let match;
  while ((match = marker.exec(source)) !== null) {
    const number = Number(match[3] || match[4]);
    if (number < 1 || number > 200) continue;
    const start = match.index + match[1].length;
    const after = source.slice(marker.lastIndex);
    matches.push({ start, end: marker.lastIndex, number, explicit: !!match[2], lead: after });
  }
  if (!matches.length) return source;
  const leadPattern = /^(?:Consider\b|Which\b|What\b|Who\b|When\b|Where\b|Why\b|How\b|Identify\b|Select\b|Choose\b|Match\b|Read\b|Study\b|Examine\b|Evaluate\b|Analyse\b|Analyze\b|Determine\b|According\b|Regarding\b|With respect\b|The following\b|A teacher\b|An? educator\b|In the\b|Among\b|Assertion\b|Given\b|Let\s|If\s)/i;
  let expected = null;
  const splitAt = [];
  for (const item of matches) {
    if (expected === null) {
      if (item.explicit || /^\s*$/.test(source.slice(0, item.start)) || /(?:^|\n)\s*$/.test(source.slice(0, item.start))) {
        expected = item.number + 1;
        splitAt.push(item.start);
      }
      continue;
    }
    if (item.number !== expected) continue;
    if (item.explicit || leadPattern.test(item.lead)) {
      splitAt.push(item.start);
      expected++;
    }
  }
  let output = source;
  for (const position of splitAt.slice(1).reverse()) output = output.slice(0, position) + '\n' + output.slice(position);
  return output;
}

function parseQuestions(text) {
  const expandedText = splitEmbeddedQuestionHeadings(text);
  const lines = expandedText.replace(/\r/g, '').split('\n')
    .map(x => x.replace(/\u00a0/g, ' ').trim())
    .filter(x => x && !/^GPSTR\s+CBT\s+Mini\s+Test\s+\d+\s+Page\s+\d+/i.test(x));
  const candidates = [];
  lines.forEach((line, i) => {
    const h = line.match(/^(?:Q\s*)?(\d{1,3})(?:\s*[.)])?(?:\s+(.*))?$/i);
    if (!h) return;
    const n = Number(h[1]);
    if (n >= 1 && n <= 200) candidates.push({ n, i, first: h[2] || '' });
  });
  let starts = [], current = [], expected = 1;
  for (const candidate of candidates) {
    // Start the question sequence only once. Statement-analysis questions
    // contain their own numbered items (1–4); those must NOT reset the
    // outer question sequence after Q41, Q42, etc.
    if (!current.length && candidate.n === 1) {
      current = [candidate];
      expected = 2;
    } else if (current.length && candidate.n === expected) {
      current.push(candidate);
      expected++;
    }
    if (current.length > starts.length) starts = current.slice();
  }
  const clean = value => String(value || '').replace(/\u00a0/g, ' ')
    .replace(/GPSTR\s+CBT\s+Mini\s+Test\s+\d+\s+Page\s+\d+/gi, '')
    .replace(/\s+/g, ' ').trim();

  return starts.map((item, index) => {
    const next = starts[index + 1]?.i ?? lines.length;
    const blockLines = [item.first, ...lines.slice(item.i + 1, next)].filter(Boolean);
    const raw = blockLines.join('\n');

    // Match-choice rows have a distinctive structure: each choice begins
    // with A-D followed by four pairs such as A-1, B-2, C-3, D-4.
    // Detect these BEFORE looking for ordinary A-D options, because the
    // matching columns also use A-D labels.
    const comboRe = /(?:^|\n|\s)([A-D])[.)]\s*((?:[A-D]\s*[-–]\s*[1-4]\s*,?\s*){4})(?=\s|$)/g;
    const combos = [];
    let cm;
    while ((cm = comboRe.exec(raw)) !== null) {
      const start = cm.index + cm[0].search(/[A-D]/);
      combos.push({ label: cm[1].toUpperCase(), value: clean(cm[2]), start, end: comboRe.lastIndex });
    }

    if (combos.length >= 4 && combos.slice(0, 4).map(x => x.label).join('') === 'ABCD') {
      const choiceStart = combos[0].start;
      const prefix = raw.slice(0, choiceStart);
      const rowRe = /(?:^|\n|\s)([A-D])[.)]\s*/g;
      const rows = [];
      let rm;
      while ((rm = rowRe.exec(prefix)) !== null) {
        const labelStart = rm.index + rm[0].search(/[A-D]/);
        rows.push({ label: rm[1].toUpperCase(), start: labelStart, bodyStart: rowRe.lastIndex });
      }
      const columnA = [], columnB = [];
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const segmentEnd = rows[r + 1]?.start ?? prefix.length;
        const segment = prefix.slice(row.bodyStart, segmentEnd).trim();
        const numberMatch = segment.match(/(?:^|\s)([1-4])[.)]\s*/);
        if (!numberMatch) continue;
        const numberStart = numberMatch.index + numberMatch[0].search(/[1-4]/);
        const numberEnd = numberStart + numberMatch[0].trim().length;
        const left = clean(segment.slice(0, numberStart));
        const right = clean(segment.slice(numberEnd));
        if (left && right) {
          columnA.push({ label: row.label, text: left });
          columnB.push({ label: numberMatch[1], text: right });
        }
      }
      const questionStem = clean(prefix.slice(0, rows[0]?.start ?? prefix.length)
        .replace(/^\s*(?:Q\s*\d{1,3}\s*[.)]\s*)?/i, '')
        .replace(/Match the following/ig, ' '));
      return {
        number: String(item.n), text: questionStem || 'Match the following',
        type: 'matching', column_a: columnA, column_b: columnB,
        options: combos.slice(0, 4).map(x => x.value)
      };
    }

    // Standard MCQ / assertion-reason / statement questions.
    const block = blockLines.map(clean);
    const optionMarkers = [];
    block.forEach((line, i) => {
      const m = line.match(/^([A-D])[.)]\s*(.*)$/i);
      if (m) optionMarkers.push({ i, letter: m[1].toUpperCase(), body: m[2] });
    });
    let optionRun = null;
    for (let j = 0; j <= optionMarkers.length - 4; j++) {
      const group = optionMarkers.slice(j, j + 4);
      if (group.map(x => x.letter).join('') === 'ABCD') optionRun = group;
    }
    let options = ['', '', '', ''], contentLines = block.slice();
    if (optionRun) {
      options = optionRun.map((marker, j) => {
        const end = optionRun[j + 1]?.i ?? block.length;
        return clean([marker.body, ...block.slice(marker.i + 1, end)].join(' '));
      });
      contentLines = block.slice(0, optionRun[0].i);
    }
    const joined = clean(contentLines.join(' '));
    const assertion = joined.match(/Assertion\s*\(A\)\s*:\s*(.*?)(?=Reason\s*\(R\)\s*:|$)/i);
    const reason = joined.match(/Reason\s*\(R\)\s*:\s*(.*?)(?=Choose the correct|$)/i);
    const statements = [];
    const statementPattern = /(?:Statement\s*(?:I|II|III|IV|[1-4])|(?:\([i-v]+\)))\s*[:.)-]?\s*([^;]+?)(?=(?:Statement\s*(?:I|II|III|IV|[1-4])|(?:\([i-v]+\)))\s*[:.)-]?|$)/gi;
    let sm;
    while ((sm = statementPattern.exec(joined)) !== null) { const value = clean(sm[1]); if (value) statements.push(value); }
    let type = assertion || reason ? 'assertion_reason' : (statements.length >= 2 ? 'statement_based' : 'mcq');
    const stem = clean(joined.replace(/Match the following/ig, ' ')
      .replace(/Assertion\s*\(A\)\s*:.*/i, '')).trim();
    const question = { number: String(item.n), text: stem, options };
    if (type !== 'mcq') question.type = type;
    if (assertion) question.assertion = clean(assertion[1]);
    if (reason) question.reason = clean(reason[1]);
    if (statements.length >= 2) question.statements = statements;
    return question;
  });
}

/* FIX: accepts both "Q1. C. Article 32" and
   "Q1. Correct Answer: C. Article 32", including flattened/two-column PDF text. */
function parseKey(text) {
  const source = String(text || '').replace(/\r/g, ' ').replace(/\s+/g, ' ');
  const numbered = {};
  const rowPattern = /\bQ\s*(\d{1,3})\s*[.)\-:]\s*(?:correct\s+answer\s*:\s*)?([A-D])\s*[.)]/gi;
  let match;
  while ((match = rowPattern.exec(source)) !== null) {
    const number = String(Number(match[1]));
    const answer = LETTERS.indexOf(match[2].toUpperCase());
    if (Number(number) >= 1 && Number(number) <= 200 && answer >= 0) numbered[number] = answer;
  }
  if (Object.keys(numbered).length) return numbered;
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const ordered = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:Q\s*\d{1,3}\s*[.)]\s*)?(?:Correct\s+Answer\s*:\s*)?([A-D])\s*[.)]\s+(\S.*)$/i);
    if (m) ordered.push(LETTERS.indexOf(m[1].toUpperCase()));
  }
  const key = {};
  ordered.slice(0, 200).forEach((answer, index) => { key[String(index + 1)] = answer; });
  return key;
}

// Remove characters that PostgreSQL jsonb cannot represent (notably U+0000
// and unpaired UTF-16 surrogates) from PDF/OCR-extracted strings.
function cleanUnicode(value) {
  if (typeof value !== 'string') return value;
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0) continue;
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        out += value[i] + value[i + 1];
        i++;
      }
      continue;
    }
    if (code >= 0xDC00 && code <= 0xDFFF) continue;
    out += value[i];
  }
  return out.normalize('NFC');
}

function getQuestionIssueMap(qs, key) {
  const counts = new Map();
  qs.forEach(q => counts.set(String(q.number), (counts.get(String(q.number)) || 0) + 1));
  const map = new Map();
  qs.forEach(q => {
    const n = String(q.number), p = [];
    if (counts.get(n) > 1) p.push('Duplicate question number');
    if (!q.text || q.text.trim().length < 5) p.push('Incomplete question stem');
    if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some(x => !String(x || '').trim())) p.push('Missing option');
    if (q.type === 'matching' && ((q.column_a || []).length !== 4 || (q.column_b || []).length !== 4)) p.push('Matching columns incomplete');
    if (!Number.isInteger(key[n]) || key[n] < 0 || key[n] > 3) p.push('Missing/invalid answer');
    map.set(q, p);
  });
  return map;
}

function validate(qs, key) {
  const seen = new Set(), issues = [];
  qs.forEach(q => {
    if (seen.has(q.number)) issues.push(`Duplicate question number ${q.number}`);
    seen.add(q.number);
    if (!q.text || q.text.length < 5) issues.push(`Q${q.number}: question text looks incomplete`);
    if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some(x => !String(x || '').trim())) issues.push(`Q${q.number}: one or more options could not be extracted; recheck the source PDF`);
    if (q.type === 'matching' && ((q.column_a || []).length !== 4 || (q.column_b || []).length !== 4)) issues.push(`Q${q.number}: matching columns could not be extracted completely`);
    if (!Number.isInteger(key[q.number]) || key[q.number] < 0 || key[q.number] > 3) issues.push(`Q${q.number}: answer missing from answer key`);
  });
  Object.keys(key).forEach(n => { if (!seen.has(n)) issues.push(`Answer key has Q${n}, but paper does not`); });
  return issues;
}

function Header() { return <header><Link to="/" className="brand">GPSTR <b>EXAM PORTAL</b></Link><Link to="/admin">Admin</Link></header>; }
function Home() { return <><Header/><main className="hero"><p className="eyebrow">DIGITAL EXAMINATION PLATFORM</p><h1>Practice like it’s<br/><em>exam day.</em></h1><p>Secure online examinations with PDF import, validation and timed candidate attempts.</p><Link className="btn" to="/admin">Open administrator dashboard →</Link></main></>; }

/* Read inline matching-column text from imported questions as well as
   questions that already have structured column_a / column_b fields. */
function getInlineMatchingColumns(value) {
  const source = String(value || '');
  const first = source.match(/Column\s*I\s*:\s*([\s\S]*?)(?=Column\s*II\s*:)/i);
  const second = source.match(/Column\s*II\s*:\s*([\s\S]*)$/i);
  if (!first || !second) return null;
  const readItems = (chunk, marker) => {
    const matches = [];
    const re = new RegExp(`(?:^|\\s)([${marker}])[.)]\\s*`, 'gi');
    let match;
    while ((match = re.exec(chunk)) !== null) {
      const start = match.index + match[0].search(new RegExp(`[${marker}]`, 'i'));
      matches.push({ label: match[1], start, bodyStart: re.lastIndex });
    }
    return matches.map((item, index) => ({
      label: item.label,
      text: chunk.slice(item.bodyStart, matches[index + 1]?.start ?? chunk.length).trim().replace(/\s+/g, ' ')
    })).filter(item => item.text);
  };
  const columnA = readItems(first[1], '1-4');
  const columnB = readItems(second[1], 'a-d');
  if (columnA.length < 2 || columnB.length < 2) return null;
  return {
    intro: source.slice(0, first.index).replace(/\s+/g, ' ').trim(),
    columnA,
    columnB
  };
}

/* Self-contained candidate renderer. It preserves the existing zero-based
   option index used by save_exam_answer and the answer-key RPC. */
function QuestionRenderer({ question, selectedOption, onSelect, disabled = false }) {
  if (!question) return null;
  const type = String(question.type || question.question_type || 'mcq').toLowerCase();
  const options = Array.isArray(question.options) ? question.options : [];
  const matching = type === 'matching' || type === 'match';
  const inlineMatching = !matching ? getInlineMatchingColumns(question.text) : null;
  const hasMatchingColumns = matching || !!inlineMatching;
  const columnA = inlineMatching?.columnA || question.column_a || [];
  const columnB = inlineMatching?.columnB || question.column_b || [];
  const assertionReason = ['assertion_reason', 'assertion-reason', 'assertionreason'].includes(type);
  const statementBased = ['statement', 'statement_based', 'statement-based'].includes(type);

  return <div className="gpstr-question-renderer">
    {(inlineMatching?.intro || (!inlineMatching && question.text)) && <h2 className="question-stem">{inlineMatching?.intro || question.text}</h2>}
    {hasMatchingColumns && <section className="panel matching-question-panel">
      <div className="matching-columns" style={{display:'grid',gridTemplateColumns:'1fr',gap:12}}>
        <div className="matching-column"><h3>Column I</h3>{columnA.map((item,i)=><p key={i}><b>{item.label || LETTERS[i] || i+1}.</b> {item.text ?? item.value ?? String(item)}</p>)}</div>
        <div className="matching-column"><h3>Column II</h3>{columnB.map((item,i)=><p key={i}><b>{item.label || 'abcd'[i] || i+1}.</b> {item.text ?? item.value ?? String(item)}</p>)}</div>
      </div>
    </section>}
    {assertionReason && <section className="panel">
      <p><b>Assertion (A)</b></p><p>{question.assertion || ''}</p>
      <p><b>Reason (R)</b></p><p>{question.reason || ''}</p>
    </section>}
    {statementBased && <section className="panel">
      <h3>Statements</h3>
      {(question.statements || []).map((statement,i)=><p key={i}><b>({i+1})</b> {typeof statement === 'string' ? statement : statement.text}</p>)}
    </section>}
    {options.map((option,i)=><button type="button" key={i}
      className={'answer candidate-option ' + (selectedOption === i ? 'selected' : '')}
      onClick={()=>onSelect?.(i)} disabled={disabled}>
      {LETTERS[i] || `${i+1}.`} {option}
    </button>)}
  </div>;
}

function Admin() {
  const [session, setSession] = useState(null), [email, setEmail] = useState(''), [password, setPassword] = useState('');
  const [title, setTitle] = useState('GPSTR Paper 1 Mock'), [minutes, setMinutes] = useState(120), [marks, setMarks] = useState(1), [negative, setNegative] = useState(0);
  const [paper, setPaper] = useState(null), [keyFile, setKeyFile] = useState(null), [qs, setQs] = useState([]), [key, setKey] = useState({}), [issues, setIssues] = useState([]);
  const [status, setStatus] = useState('Sign in to administer examinations.'), [busy, setBusy] = useState(false), [published, setPublished] = useState(null), [exams, setExams] = useState([]), [results, setResults] = useState([]), [selected, setSelected] = useState('');
  const questionIssueMap = getQuestionIssueMap(qs, key);
  const validQs = qs.filter(q => (questionIssueMap.get(q) || []).length === 0);
  const excludedQs = qs.filter(q => (questionIssueMap.get(q) || []).length > 0);
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  const loadExams = useCallback(async () => {
    if (!session) return;
    const { data, error } = await supabase.rpc('admin_list_exams');
    if (error) { setStatus('Could not load exams: ' + error.message); return; }
    setExams(Array.isArray(data) ? data : []);
  }, [session]);
  useEffect(() => { if (session) loadExams(); }, [session, loadExams]);
  async function signIn(e) {
    e.preventDefault(); setBusy(true);
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) { setStatus('Sign-in failed: ' + error.message); return; }
    setSession(data.session); setStatus('Signed in.');
  }
  async function readPdfs() {
    if (!paper || !keyFile) { setStatus('Select both PDF files.'); return; }
    setBusy(true); setStatus('Reading PDFs…');
    try {
      const [pt, kt] = await Promise.all([pdfText(paper, { ocrKannada: true }), pdfText(keyFile)]);
      if (pt.trim().length < 100) throw Error('Question paper appears scanned or has no selectable text. OCR is required.');
      if (kt.trim().length < 10) throw Error('Answer key appears scanned or has no selectable text.');
      const q = parseQuestions(pt), k = parseKey(kt), problems = validate(q, k);
      setQs(q); setKey(k); setIssues(problems);
      setStatus(`OCR read ${q.length} question blocks and ${Object.keys(k).length} answer entries. Check every Kannada line against the PDF before publishing.`);
    } catch (e) { setStatus('Import error: ' + e.message); }
    finally { setBusy(false); }
  }

  async function publish() {
    if (!validQs.length) { setStatus('Publishing blocked: no valid questions remain after exclusions.'); return; }
    const excludedCount = excludedQs.length;
    const prompt = excludedCount ? `Publish ${validQs.length} valid questions and exclude ${excludedCount} question(s) with issues? Excluded questions will not reach candidates. Continue?` : `All ${validQs.length} questions passed structural checks. Publish?`;
    if (!window.confirm(prompt)) return;
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const cleanQuestionValue = value => {
      if (typeof value === 'string') return cleanUnicode(value);
      if (Array.isArray(value)) return value.map(cleanQuestionValue);
      if (value && typeof value === 'object') return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, cleanQuestionValue(v)])
      );
      return value;
    };
    const publicQs = validQs.map(q => cleanQuestionValue({
      ...q, number: String(q.number), text: String(q.text || ''),
      options: (q.options || []).map(option => String(option || ''))
    }));
    const validKey = {};
    validQs.forEach(q => { validKey[String(q.number)] = key[String(q.number)]; });
    setBusy(true); setStatus(`Publishing ${validQs.length} valid questions; excluding ${excludedCount}…`);
    try {
      const { data, error } = await supabase.rpc('publish_exam', {
        p_title: cleanUnicode(title.trim()), p_questions: publicQs, p_answer_key: validKey,
        p_access_code: code, p_duration_seconds: Number(minutes) * 60,
        p_marks_per_question: Number(marks), p_negative_marks: Number(negative)
      });
      if (error) throw error;
      const examId = typeof data === 'string' ? data : (data?.id || data?.exam_id);
      if (!examId) throw new Error('The publish function returned no exam ID. Check the publish_exam RPC return value.');
      setPublished({ id: examId, code });
      setStatus(`Published ${validQs.length} valid questions. Excluded ${excludedCount}. Access code: ${code}`);
      await loadExams();
    } catch (e) {
      console.error('Exam publishing failed:', e);
      setStatus('PUBLISH ERROR: ' + (e?.message || String(e)));
    } finally { setBusy(false); }
  }

  async function showResults(id) {
    setSelected(id);
    const { data, error } = await supabase.rpc('admin_exam_results', { p_exam_id: id });
    if (error) { setStatus('Results error: ' + error.message); return; }
    setResults(Array.isArray(data) ? data : []);
  }
  async function signOut() { await supabase.auth.signOut(); setSession(null); setExams([]); setResults([]); }
  if (!supabase) return <><Header/><main className="page panel"><h1>Supabase configuration missing</h1><p>Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel.</p></main></>;
  if (!session) return <><Header/><main className="page panel"><h1>Administrator sign in</h1><form onSubmit={signIn}><label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} required/></label><label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required/></label><button className="btn" disabled={busy}>Sign in</button></form><p>{status}</p></main></>;
  return <><Header/><main className="page"><div className="top"><h1>Administrator dashboard</h1><button onClick={signOut}>Sign out</button></div><p>{session.user.email}</p><p>{status}</p>
    <section className="panel"><h2>Import examination</h2>
      <label>Exam title<input value={title} onChange={e => setTitle(e.target.value)}/></label>
      <label>Duration in minutes<input type="number" min="1" value={minutes} onChange={e => setMinutes(e.target.value)}/></label>
      <label>Marks per question<input type="number" min="0" step="0.25" value={marks} onChange={e => setMarks(e.target.value)}/></label>
      <label>Negative marks per wrong answer<input type="number" min="0" step="0.25" value={negative} onChange={e => setNegative(e.target.value)}/></label>
      <label>Question paper PDF<input type="file" accept="application/pdf" onChange={e => setPaper(e.target.files?.[0] || null)}/>{paper?.name}</label>
      <label>Answer key PDF<input type="file" accept="application/pdf" onChange={e => setKeyFile(e.target.files?.[0] || null)}/>{keyFile?.name}</label>
      <button className="btn" onClick={readPdfs} disabled={busy}>Read both PDFs and validate</button>
    </section>
    {qs.length > 0 && <><section className="panel"><h2>Import summary</h2><div className="stats"><b>{qs.length}<small>Imported</small></b><b>{validQs.length}<small>Eligible to publish</small></b><b>{excludedQs.length}<small>Will be excluded</small></b></div></section>
      <section className="panel"><h2>Validation report</h2>{excludedQs.length ? <><p className="issue">{excludedQs.length} question(s) will be excluded and not uploaded.</p>{excludedQs.map((q, i) => <p className="issue" key={q.number + '-' + i}>Q{q.number}: {(questionIssueMap.get(q) || []).join('; ')}</p>)}</> : <p className="good">All questions passed structural checks.</p>}<p>Only complete questions with four options and a valid answer are published.</p></section>
      <section className="panel"><h2>Question preview</h2>{qs.map(q => <article className="q" key={q.number}><b>Q{q.number}</b><p>{q.text}</p>{q.type === 'matching' && <div className="matching-columns" style={{display:'grid',gridTemplateColumns:'1fr',gap:12}}><div><b>Column I</b>{(q.column_a || []).map((x,i)=><p key={i}>{x.label}. {x.text}</p>)}</div><div><b>Column II</b>{(q.column_b || []).map((x,i)=><p key={i}>{x.label}. {x.text}</p>)}</div></div>}{q.assertion && <p><b>Assertion:</b> {q.assertion}</p>}{q.reason && <p><b>Reason:</b> {q.reason}</p>}{(q.options || []).map((o, i) => <p key={i}>{LETTERS[i]}. {o || <i>Option not detected</i>}</p>)}<p><b>Answer key:</b> {LETTERS[key[q.number]] || 'Missing'}</p></article>)}</section>
      <section className="panel"><p><b>Publishing preview:</b> {validQs.length} valid questions; {excludedQs.length} excluded.</p><button className="btn" disabled={busy || validQs.length === 0} onClick={publish}>{busy ? 'Publishing…' : `Publish ${validQs.length} valid questions`}</button><p className="publish-status" role="status" aria-live="polite">{status}</p>{published && <p>Candidate link: {location.origin}/exam/{published.id}<br/>Access code: <b>{published.code}</b></p>}</section></>}
    <section className="panel"><div className="top"><h2>Published examinations</h2><button onClick={loadExams}>Refresh</button></div>{exams.length === 0 ? <p>No examinations found.</p> : exams.map(x => <article className="q" key={x.id}><b>{x.title}</b><p>{x.published ? 'Published' : 'Unpublished'} · Attempts: {x.attempts ?? 0}</p><button onClick={() => showResults(x.id)}>View results</button></article>)}</section>
    {selected && <section className="panel"><h2>Candidate results</h2>{results.length === 0 ? <p>No submitted attempts yet.</p> : <div style={{ overflowX: 'auto' }}><table><thead><tr><th>Candidate</th><th>Correct</th><th>Incorrect</th><th>Unanswered</th><th>Score</th><th>Time (sec)</th></tr></thead><tbody>{results.map((r, i) => <tr key={i}><td>{r.candidate_name}</td><td>{r.correct}</td><td>{r.incorrect}</td><td>{r.unanswered}</td><td>{r.score}</td><td>{r.time_taken_seconds}</td></tr>)}</tbody></table></div>}</section>}
  </main></>;
}

function Candidate() {
  const { slug } = useParams(), [name, setName] = useState(''), [code, setCode] = useState(''), [attempt, setAttempt] = useState(null), [answers, setAnswers] = useState({}), [idx, setIdx] = useState(0), [left, setLeft] = useState(0), [result, setResult] = useState(null), [status, setStatus] = useState('Enter your name and access code.'), [busy, setBusy] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(true), [marked, setMarked] = useState({});
  const storageKey = 'gpstr_attempt_' + slug;
  useEffect(() => { try { const savedAttempt = sessionStorage.getItem(storageKey); if (!savedAttempt) return; const active = JSON.parse(savedAttempt); if (!active?.attempt_id || !active?.candidate_token) return; const a = sessionStorage.getItem(storageKey + '_answers'); if (a) setAnswers(JSON.parse(a)); const m = sessionStorage.getItem(storageKey + '_marked'); if (m) setMarked(JSON.parse(m)); } catch {} }, [storageKey]);
  useEffect(() => { try { const saved = sessionStorage.getItem(storageKey); if (saved) { const a = JSON.parse(saved); if (a.attempt_id && a.candidate_token) { setAttempt(a); setLeft(Math.max(0, Math.floor((new Date(a.expires_at).getTime() - Date.now()) / 1000))); } } } catch {} }, [storageKey]);
  async function start(e) {
    e.preventDefault(); setBusy(true);
    sessionStorage.removeItem(storageKey + '_answers');
    sessionStorage.removeItem(storageKey + '_marked');
    setAnswers({}); setMarked({}); setIdx(0); setResult(null);
    const { data, error } = await supabase.rpc('start_exam', { p_exam_id: slug, p_candidate_name: name.trim(), p_access_code: code.trim() });
    setBusy(false);
    if (error) { setStatus('Unable to start: ' + error.message); return; }
    const a = { attempt_id: data.attempt_id, candidate_token: data.candidate_token, title: data.title, questions: data.questions, duration_seconds: data.duration_seconds, expires_at: new Date(Date.now() + Number(data.duration_seconds) * 1000).toISOString() };
    sessionStorage.setItem(storageKey, JSON.stringify(a)); setAttempt(a); setLeft(Number(data.duration_seconds)); setStatus('Exam started. Answers are saved to the server when selected.');
  }
  const submit = useCallback(async () => {
    if (!attempt || result || busy) return;
    setBusy(true); setStatus('Submitting examination…');
    const { data, error } = await supabase.rpc('submit_exam', { p_attempt_id: attempt.attempt_id, p_candidate_token: attempt.candidate_token });
    setBusy(false);
    if (error) { setStatus('Submission failed: ' + error.message + '. Keep this page open and retry.'); return; }
    setResult(data);
    sessionStorage.removeItem(storageKey); sessionStorage.removeItem(storageKey + '_answers'); sessionStorage.removeItem(storageKey + '_marked');
    setAnswers({}); setMarked({});
    setStatus('Examination submitted. You may start another attempt using the same name and access code.');
  }, [attempt, result, busy, storageKey]);
  useEffect(() => { if (!attempt || result) return; const timer = setInterval(() => setLeft(s => Math.max(0, s - 1)), 1000); return () => clearInterval(timer); }, [attempt, result]);
  useEffect(() => { if (attempt && !result && left === 0) submit(); }, [attempt, result, left, submit]);
  async function choose(option) {
    if (busy || result) return;
    const q = attempt.questions[idx], n = String(q.number);
    setBusy(true); setStatus('Saving answer…');
    try {
      const { error } = await supabase.rpc('save_exam_answer', { p_attempt_id: attempt.attempt_id, p_candidate_token: attempt.candidate_token, p_question_number: n, p_selected_option: option });
      if (error) throw error;
      setAnswers(old => { const next = { ...old, [n]: option }; sessionStorage.setItem(storageKey + '_answers', JSON.stringify(next)); return next; });
      setStatus('Answer saved.');
    } catch (e) {
      console.error('Save answer failed:', e);
      setStatus('Answer could not be saved: ' + (e?.message || String(e)));
    } finally { setBusy(false); }
  }
  if (!supabase) return <main className="page panel">Exam service is not configured.</main>;
  if (!attempt && !result) return <><Header/><main className="page panel"><h1>Candidate examination</h1><form onSubmit={start}><label>Candidate name<input value={name} onChange={e => setName(e.target.value)} required minLength="2"/></label><label>Access code<input value={code} onChange={e => setCode(e.target.value)} required/></label><button className="btn" disabled={busy}>{busy ? 'Starting…' : 'Start examination'}</button></form><p>{status}</p></main></>;
  if (result) return <><Header/><main className="page panel"><h1>Examination submitted</h1><div className="stats"><b>{result.correct}<small>Correct</small></b><b>{result.incorrect}<small>Incorrect</small></b><b>{result.unanswered}<small>Unanswered</small></b><b>{result.score}<small>Score</small></b></div><p>Attempted: {result.attempted ?? (result.correct + result.incorrect)} · Time taken: {fmt(result.time_taken_seconds)}</p><section className="panel"><h2>Review incorrect and unanswered questions</h2>{(result.review_questions || []).length === 0 ? <p>Excellent! You answered every question correctly.</p> : (result.review_questions || []).map((item, i) => <article className="q" key={item.number || i}><b>Question {item.number}</b><p>{item.text}</p>{(item.options || []).map((option, j) => <p key={j}>{LETTERS[j]}. {option}</p>)}<p><b>Status:</b> {item.status === 'unanswered' ? 'Not attempted' : 'Incorrect'}</p><p><b>Your answer:</b> {Number.isInteger(item.selected_option) ? LETTERS[item.selected_option] : 'Not attempted'}</p><p><b>Correct answer:</b> <span className="good">{LETTERS[item.correct_option] || 'Unknown'}</span></p></article>)}</section><button className="btn" onClick={() => { setResult(null); setAttempt(null); setAnswers({}); setMarked({}); setIdx(0); setLeft(0); setStatus('Enter your name and access code to start a new attempt.'); }}>Start another attempt</button></main></>;
  if (!attempt.questions?.length) return <main className="page panel">No questions were returned. {status}</main>;
  const q = attempt.questions[idx], total = attempt.questions.length;
  const attempted = Object.keys(answers).filter(n => attempt.questions.some(item => String(item.number) === n)).length;
  const markedCount = Object.values(marked).filter(Boolean).length;
  function toggleMark() {
    const n = String(attempt.questions[idx].number), next = { ...marked, [n]: !marked[n] };
    setMarked(next); sessionStorage.setItem(storageKey + '_marked', JSON.stringify(next));
  }
  async function clearAnswer() {
    if (busy || result) return;
    const n = String(attempt.questions[idx].number);
    setBusy(true); setStatus('Clearing saved answer…');
    try {
      const { data, error } = await supabase.rpc('clear_exam_answer', { p_attempt_id: attempt.attempt_id, p_candidate_token: attempt.candidate_token, p_question_number: n });
      if (error) throw error;
      if (data?.answer_still_exists === true) throw new Error('The server still has an answer saved for this question.');
      setAnswers(old => { const next = { ...old }; delete next[n]; sessionStorage.setItem(storageKey + '_answers', JSON.stringify(next)); return next; });
      setStatus('Answer cleared and saved on the server.');
    } catch (e) {
      console.error('Clear answer failed:', e);
      setStatus('Could not clear answer: ' + (e?.message || String(e)));
    } finally { setBusy(false); }
  }
  return <main className="candidate-shell">
    <div className="candidate-header"><div className="candidate-exam-title">{attempt.title}</div><div className="candidate-header-right"><b className="timer">Time Left: {fmt(left)}</b><button className="submit-top" disabled={busy} onClick={submit}>Submit Exam</button></div></div>
    <div className="candidate-layout">
      <section className="candidate-question"><div className="question-meta"><b>Question {idx + 1} of {total}</b><span>{answers[String(q.number)] !== undefined ? 'Answered' : 'Not answered'}</span></div>
        <QuestionRenderer question={q} selectedOption={answers[String(q.number)]} onSelect={choose} disabled={busy || !!result}/>
        <div className="candidate-controls"><button disabled={idx === 0} onClick={() => setIdx(x => Math.max(0, x - 1))}>Previous</button><button onClick={clearAnswer} disabled={answers[String(q.number)] === undefined || busy}>Clear Answer</button><button className={marked[String(q.number)] ? 'marked-control' : ''} onClick={toggleMark}>{marked[String(q.number)] ? 'Unmark Review' : 'Mark for Review'}</button><button className="next-control" disabled={idx === total - 1} onClick={() => setIdx(x => Math.min(total - 1, x + 1))}>Next</button></div>
      </section>
      <aside className="candidate-sidebar"><div className="palette-heading"><b>Question Palette (1–{total})</b><button onClick={() => setPaletteOpen(v => !v)}>{paletteOpen ? 'Hide' : 'Show'}</button></div>
        {paletteOpen && <><div className="palette-grid">{attempt.questions.map((item, i) => { const n = String(item.number), answered = answers[n] !== undefined, isMarked = !!marked[n]; return <button key={n + '-' + i} className={'palette-cell ' + (answered ? 'is-answered ' : '') + (isMarked ? 'is-marked ' : '') + (i === idx ? 'is-current' : '')} onClick={() => setIdx(i)}>{i + 1}</button>; })}</div>
          <div className="palette-legend"><span><i className="legend-dot answered-dot"/> Answered</span><span><i className="legend-dot"/> Not answered</span><span><i className="legend-dot marked-dot"/> Marked for review</span><span><i className="legend-dot current-dot"/> Current question</span></div>
          <div className="palette-progress"><div><b>{attempted}</b><span>Attempted</span></div><div><b>{total - attempted}</b><span>Not answered</span></div><div><b>{markedCount}</b><span>Marked</span></div></div><div className="progress-track"><div style={{ width: (total ? attempted / total * 100 : 0) + '%' }}/></div></>}
      </aside>
    </div><p className="candidate-status">{status}</p></main>;
}
function App() { return <Routes><Route path="/" element={<Home/>}/><Route path="/admin" element={<Admin/>}/><Route path="/exam/:slug" element={<Candidate/>}/></Routes>; }
createRoot(document.getElementById('root')).render(<BrowserRouter><App/></BrowserRouter>);
