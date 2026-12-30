// The kinds of document a guest may show. Only ID cards and passports are read automatically (idRead.js): the
// others are laid out differently each time, so reading them would only cost time and fill in wrong details.
export const DOC_TYPES = [
  ['id', 'Şəxsiyyət vəsiqəsi'], ['passport', 'Pasport'], ['mygov', 'myGov'],
  ['license', 'Sürücülük vəsiqəsi'], ['military', 'Hərbi bilet'], ['other', 'Digər'],
];
export const isRead = (type) => type === 'id' || type === 'passport';
export const docOptions = (type) => DOC_TYPES.map(([k, label]) => `<option value="${k}" ${k === type ? 'selected' : ''}>${label}</option>`).join('');
/** Plain text, not HTML: "Hərbi bilet", "Digər: nikah şəhadətnaməsi"; '' for files added before the kinds existed. */
export const docLabel = (f) => {
  const label = DOC_TYPES.find(([k]) => k === f.doc_type)?.[1] || '';
  return f.doc_note ? `${label}: ${f.doc_note}` : label;
};
