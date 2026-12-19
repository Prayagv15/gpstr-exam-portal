GPSTR Kannada PDF OCR fix

Upload these two files to the repository:
1. src/main.jsx  -> replace the existing src/main.jsx
2. package.json  -> replace the existing package.json

Then commit both changes. Vercel will install tesseract.js during the build.
The import process first uses PDF.js. If it detects signs of broken Kannada
font mapping, it renders pages and runs Kannada + English OCR. OCR requires
an internet connection on the admin device the first time it downloads the
Kannada language data. Always inspect the question preview before publishing;
OCR can make mistakes, especially with small or low-quality scans.
