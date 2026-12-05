/* Loads the statement-reading code only when a statement is first used (the first click on the upload box, a dropped file, the sample, or a read): the
   on-device anonymiser (anonymizer.js), the redactor (redactor.js), the Excel / camt / PDF-lines readers (statement-formats.js), the scan reader
   (redact-io.js, which in turn loads pdf.js and the text recognition only when a PDF or a photo is read) and the privacy step around them (privacy.js).
   A visitor who only looks at the list never downloads them. window.SZLazy.load() -> a promise that resolves when SZAnon, SZRedact, SZFormats,
   SZRedactIO and SZPrivacy exist; one load for any number of calls; after a failure the next call tries again. The scripts run in this order. */
(() => {
  const FILES = ['/anonymizer.js', '/redactor.js', '/statement-formats.js', '/redact-io.js', '/privacy.js'];
  let loading = null;
  const add = (src) => new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = src; s.async = false;   // dynamically added scripts run in the order they were added only with async = false
    s.onload = ok; s.onerror = () => bad(new Error('Could not load the file reader. Check your connection and try again.'));
    document.head.append(s);
  });
  window.SZLazy = { load: () => loading || (loading = Promise.all(FILES.map(add)).then(() => undefined, (e) => { loading = null; throw e; })), files: FILES };
})();
