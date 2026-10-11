// File types by extension, and the kinds the web apps use for icons and previews.
const TYPES = {
  // images
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff', ico: 'image/x-icon',
  dng: 'image/x-adobe-dng', cr2: 'image/x-canon-cr2', nef: 'image/x-nikon-nef', arw: 'image/x-sony-arw',
  // video
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv', flv: 'video/x-flv', '3gp': 'video/3gpp', ts: 'video/mp2t', mts: 'video/mp2t', m2ts: 'video/mp2t',
  // audio
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/opus', wma: 'audio/x-ms-wma',
  // documents
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', log: 'text/plain',
  json: 'application/json', xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml', ini: 'text/plain', conf: 'text/plain',
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', jsx: 'text/javascript',
  tsx: 'text/typescript', py: 'text/x-python', java: 'text/x-java', c: 'text/x-c', h: 'text/x-c', cpp: 'text/x-c++', cs: 'text/x-csharp',
  go: 'text/x-go', rs: 'text/x-rust', rb: 'text/x-ruby', php: 'text/x-php', sh: 'text/x-shellscript', ps1: 'text/plain', bat: 'text/plain', sql: 'text/x-sql',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  rtf: 'application/rtf', epub: 'application/epub+zip',
  ics: 'text/calendar', vcf: 'text/vcard', eml: 'message/rfc822',
  // archives
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', tar: 'application/x-tar', gz: 'application/gzip', tgz: 'application/gzip',
  iso: 'application/x-iso9660-image', apk: 'application/vnd.android.package-archive', exe: 'application/x-msdownload', msi: 'application/x-msi', dmg: 'application/x-apple-diskimage',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
};

export function mimeOf(name) {
  const ext = String(name).toLowerCase().split('.').pop();
  return TYPES[ext] || 'application/octet-stream';
}

/** folder | image | video | audio | pdf | text | doc | sheet | slides | archive | file */
export function kindOf(file) {
  if (file.is_folder) return 'folder';
  const m = file.mime || mimeOf(file.name);
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf') return 'pdf';
  if (/wordprocessing|msword|opendocument\.text|rtf/.test(m)) return 'doc';
  if (/spreadsheet|ms-excel|text\/csv|tab-separated/.test(m)) return 'sheet';
  if (/presentation|powerpoint/.test(m)) return 'slides';
  if (/zip|rar|7z|tar|gzip|iso9660/.test(m)) return 'archive';
  if (m.startsWith('text/') || /json|xml|javascript|yaml/.test(m)) return 'text';
  return 'file';
}

/** Browsers can show these directly; everything else is download-only. */
export const inlineSafe = (mime) => /^(image\/(png|jpeg|gif|webp|bmp|avif)|video\/(mp4|webm|quicktime)|audio\/|application\/pdf$|text\/plain$)/.test(mime || '');
/** ffmpeg can make a thumbnail for these. */
export const thumbable = (file) => !file.is_folder && /^(image\/(?!svg|x-icon)|video\/)/.test(file.mime || '');
