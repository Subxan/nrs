// Reads text from a picture in this browser (tesseract.js, files in /ocr/): the photo of the document isn't sent
// anywhere for it, the server has no work with it, and it goes on without internet once the files (about 5 MB)
// are on this computer. sw.js keeps them; a new version of the program doesn't fetch them again.
const DIR = '/ocr/7.0.0';
const FILES = ['tesseract.esm.min.js', 'worker.min.js', 'tesseract-core-simd-lstm.js', 'tesseract-core-simd-lstm.wasm', 'eng.traineddata.gz', 'aze.traineddata.gz'];
const IDLE = 5 * 60000; // the readers take memory: let go when nobody has used them for a while

const readers = new Map(); // language → promise of a worker
let idle;

async function start(lang) {
  const { default: T } = await import(`${DIR}/tesseract.esm.min.js`);
  const base = location.origin + DIR;
  let failed;
  const broken = new Promise((_, no) => { failed = no; });
  const w = await Promise.race([broken, T.createWorker(lang, 1, {
    workerPath: `${base}/worker.min.js`, corePath: `${base}/tesseract-core-simd-lstm.js`, langPath: base,
    workerBlobURL: false, cacheMethod: 'none', errorHandler: (e) => failed(new Error(String(e))),
  })]);
  broken.catch(() => {});
  return w;
}

/** The text of a canvas. lang: 'eng' or 'aze'; mrz: only the letters, digits and "<" of a document's code lines. */
export async function readText(canvas, lang, mrz = false) {
  if (!readers.has(lang)) {
    const p = start(lang);
    readers.set(lang, p);
    p.catch(() => readers.delete(lang)); // e.g. no internet the first time: tried again with the next photo
  }
  const w = await readers.get(lang);
  clearTimeout(idle);
  idle = setTimeout(() => { for (const r of readers.values()) r.then((x) => x.terminate()).catch(() => {}); readers.clear(); }, IDLE);
  await w.setParameters({ tessedit_pageseg_mode: mrz ? '6' : '11', tessedit_char_whitelist: mrz ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<' : '' });
  return (await w.recognize(canvas)).data.text;
}

/** Fetches the files ahead, one by one, so that the first guest doesn't wait and an outage doesn't matter. */
export async function prepareReader() {
  for (const f of FILES) await (await fetch(`${DIR}/${f}`, { priority: 'low' })).arrayBuffer();
}
