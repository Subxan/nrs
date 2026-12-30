// Makes a chosen file ready to send: photos are shrunk (longest side 1800 px, JPEG), PDFs go as they are.
// Used by the forms and by the phone's camera page.
const MAX_BYTES = 8 * 1024 * 1024;

const readAsDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('Faylı oxumaq olmadı'));
  r.readAsDataURL(blob);
});

/** { name, data (data: URL), preview (data: URL or ''), pdf } ready to send. Throws with a message for reception. */
export async function prepareFile(file) {
  const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (!pdf && !file.type.startsWith('image/')) throw new Error(`${file.name}: yalnız şəkil və ya PDF yükləmək olar`);
  if (pdf) {
    if (file.size > MAX_BYTES) throw new Error(`${file.name}: fayl çox böyükdür (ən çox 8 MB)`);
    return { name: file.name, data: await readAsDataUrl(file), preview: '', pdf: true };
  }
  const src = await readAsDataUrl(file);
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(`${file.name}: şəkli açmaq olmadı`));
    i.src = src;
  });
  const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL('image/jpeg', 0.85);
  const name = file.name.replace(/\.(png|webp|heic|heif|jpe?g)$/i, '') + '.jpg';
  return { name: name === '.jpg' ? 'vesiqe.jpg' : name, data, preview: data, pdf: false };
}
