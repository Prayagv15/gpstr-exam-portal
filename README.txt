GPSTR Kannada PDF import fix

This patch addresses Kannada PDFs whose text layer looks partly readable but whose
option labels are damaged. The current src/main.jsx keeps PDF text extraction unless
it detects a severe mapping error. Replace its existing async function pdfText(file)
with the function in pdfText-replacement.txt.

Important:
- This is a targeted source patch, not a complete replacement main.jsx.
- It uses the existing tesseract.js dependency and existing createOcrWorker import.
- Kannada-containing pages are OCR-checked at 3x scale; other pages retain PDF.js text.
- After applying, commit to main and wait for a successful Vercel Production deployment.
- Test Q4 and Q8 in the uploaded Mini Test 2 PDFs. Do not publish if any option remains
  as "Option not detected"; verify all OCR text against the source PDF.
