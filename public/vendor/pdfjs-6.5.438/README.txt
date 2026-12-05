pdf.js 6.5.438 (Mozilla, Apache-2.0), copied from node_modules/pdfjs-dist/build by hand.
Used only to read the text of a PDF statement in the browser; loaded only when a PDF is chosen.
Update: npm i -D pdfjs-dist@latest, copy build/pdf.min.mjs and build/pdf.worker.min.mjs (and wasm, standard_fonts) into a NEW folder public/vendor/pdfjs-<version>, and change the folder in public/privacy.js and public/redact-io.js (the folder name is the cache key: files in it are cached for a year).
