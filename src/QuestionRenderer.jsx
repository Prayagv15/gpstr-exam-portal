import React from "react";

/**
 * GPSTR structured question renderer.
 *
 * Supported question shapes:
 * 1) MCQ:
 *    { number, type: "mcq", text, options: ["...", "...", "...", "..."] }
 * 2) Matching:
 *    { number, type: "matching", text,
 *      column_a: [{label:"A", text:"CPU"}, ...],
 *      column_b: [{label:"1", text:"Executes instructions"}, ...],
 *      options: ["A-1, B-2, ...", ...] }
 * 3) Assertion–Reason:
 *    { number, type: "assertion_reason", assertion, reason, options: [...] }
 * 4) Statement-based:
 *    { number, type: "statement", text, statements: ["...", "..."], options: [...] }
 *
 * The selected answer remains a zero-based option index (0–3), so it is
 * compatible with the existing save_exam_answer / answer_key RPC contract.
 */

const LETTERS = ["A", "B", "C", "D"];

const styles = {
  block: { margin: "14px 0", padding: "14px", border: "1px solid #dfe6ef", borderRadius: 10, background: "#fbfcfe" },
  subhead: { margin: "0 0 8px", fontWeight: 750, color: "#24344d" },
  body: { margin: "0", lineHeight: 1.65, whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  pairGrid: { display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)", gap: 12 },
  pair: { display: "flex", gap: 10, padding: "9px 10px", borderBottom: "1px solid #e7ecf3", lineHeight: 1.5 },
  pairLabel: { minWidth: 22, fontWeight: 800, color: "#2458bd" },
  option: { display: "flex", alignItems: "flex-start", gap: 10, width: "100%", textAlign: "left", padding: "13px 14px", margin: "8px 0", border: "1px solid #cbd5e3", borderRadius: 9, background: "#fff", color: "#18243a", fontSize: 16, lineHeight: 1.5, cursor: "pointer" },
  optionSelected: { border: "2px solid #2458bd", background: "#edf3ff" },
  optionLetter: { flex: "0 0 24px", fontWeight: 800, color: "#2458bd" },
  statement: { display: "flex", gap: 10, padding: "8px 0", lineHeight: 1.6, borderBottom: "1px solid #e7ecf3" }
};

function MatchingColumns({ question }) {
  const left = Array.isArray(question.column_a) ? question.column_a : [];
  const right = Array.isArray(question.column_b) ? question.column_b : [];
  if (!left.length && !right.length) return null;
  return (
    <div style={styles.block}>
      <div style={styles.pairGrid}>
        <div>
          <p style={styles.subhead}>Column I</p>
          {left.map((item, i) => (
            <div style={styles.pair} key={`a-${i}`}>
              <span style={styles.pairLabel}>{item.label || LETTERS[i] || `${i + 1}.`}</span>
              <span>{item.text ?? item.value ?? String(item)}</span>
            </div>
          ))}
        </div>
        <div>
          <p style={styles.subhead}>Column II</p>
          {right.map((item, i) => (
            <div style={styles.pair} key={`b-${i}`}>
              <span style={styles.pairLabel}>{item.label || i + 1}</span>
              <span>{item.text ?? item.value ?? String(item)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function AssertionReason({ question }) {
  if (!question.assertion && !question.reason) return null;
  return (
    <div style={styles.block}>
      <p style={styles.subhead}>Assertion (A)</p>
      <p style={styles.body}>{question.assertion || "Not provided"}</p>
      <div style={{ height: 12 }} />
      <p style={styles.subhead}>Reason (R)</p>
      <p style={styles.body}>{question.reason || "Not provided"}</p>
    </div>
  );
}

function Statements({ statements }) {
  if (!Array.isArray(statements) || !statements.length) return null;
  return (
    <div style={styles.block}>
      <p style={styles.subhead}>Statements</p>
      {statements.map((statement, i) => (
        <div style={styles.statement} key={i}>
          <b style={{ minWidth: 24 }}>{`(${i + 1})`}</b>
          <span>{typeof statement === "string" ? statement : statement.text}</span>
        </div>
      ))}
    </div>
  );
}

export default function QuestionRenderer({
  question,
  selectedOption,
  onSelect,
  disabled = false,
  showNumber = false
}) {
  if (!question) return null;
  const type = String(question.type || question.question_type || "mcq").toLowerCase();
  const options = Array.isArray(question.options) ? question.options : [];
  const isMatching = type === "matching" || type === "match";
  const isAssertionReason = ["assertion_reason", "assertion-reason", "assertionreason"].includes(type);
  const isStatement = ["statement", "statement_based", "statement-based"].includes(type);

  return (
    <section className="gpstr-question-renderer">
      {showNumber && <div style={{ fontWeight: 800, marginBottom: 10 }}>Q{question.number}</div>}

      {question.text && <p className="question-stem" style={styles.body}>{question.text}</p>}

      {isMatching && <MatchingColumns question={question} />}
      {isAssertionReason && <AssertionReason question={question} />}
      {isStatement && <Statements statements={question.statements} />}

      <div className="gpstr-answer-options">
        {options.map((option, index) => {
          const selected = selectedOption === index;
          return (
            <button
              type="button"
              key={index}
              disabled={disabled}
              aria-pressed={selected}
              onClick={() => onSelect?.(index)}
              style={{ ...styles.option, ...(selected ? styles.optionSelected : {}), opacity: disabled ? 0.75 : 1 }}
              className={`answer candidate-option ${selected ? "selected" : ""}`}
            >
              <span style={styles.optionLetter}>{LETTERS[index] || `${index + 1}.`}</span>
              <span>{option}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
